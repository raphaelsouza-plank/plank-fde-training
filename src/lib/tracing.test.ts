import { generateText, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { costOf } from "./providers";
import {
  failovers,
  recordTrace,
  spend,
  traced,
  traceSummary,
  withTrace,
  type Trace,
} from "./tracing";
import { asOwner } from "./fixtures/owner";

const CHAT = { caller: "visitor-1", name: "chat", prompt: "chat-v1" };

const USAGE = {
  inputTokens: {
    total: 1_000,
    noCache: 200,
    cacheRead: 800,
    cacheWrite: undefined,
  },
  outputTokens: { total: 100, text: 100, reasoning: undefined },
};

const FINISH = {
  finishReason: { unified: "stop" as const, raw: undefined },
  usage: USAGE,
};

/** What a call with USAGE costs on `model`: 800 of its 1,000 input tokens cached. */
function dollarsOn(model: string) {
  return costOf(model, {
    inputTokens: 1_000,
    outputTokens: 100,
    inputTokenDetails: { cacheReadTokens: 800 },
  });
}

/** A model that answers "Hi." with USAGE, or fails as `fail` says. */
function mock({
  id = "claude-haiku-5-5",
  fail,
  usage = FINISH.usage,
}: {
  id?: string;
  fail?: "generate" | "doStream" | "part" | "empty part";
  usage?: typeof FINISH.usage;
} = {}) {
  return new MockLanguageModelV4({
    modelId: id,
    doGenerate: async () => {
      if (fail === "generate") throw new Error("overloaded");
      return {
        content: [{ type: "text", text: "Hi." }],
        ...FINISH,
        usage,
        warnings: [],
      };
    },
    doStream: async () => {
      if (fail === "doStream") throw new Error("connection refused");
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "1" });
            controller.enqueue({ type: "text-delta", id: "1", delta: "Hi." });
            controller.enqueue({ type: "text-end", id: "1" });
            if (fail === "part" || fail === "empty part") {
              controller.enqueue({
                type: "error",
                error: fail === "part" ? new Error("cut off") : undefined,
              });
            }
            controller.enqueue({ type: "finish", ...FINISH });
            controller.close();
          },
        }),
      };
    },
  });
}

async function traces() {
  return query(
    `SELECT caller, name, prompt, model, input, output, cached, dollars, ms, ok, error
     FROM traces ORDER BY seq`,
  );
}

const PARAMS = {
  prompt: [
    {
      role: "user" as const,
      content: [{ type: "text" as const, text: "Hello" }],
    },
  ],
};

async function drain(stream: ReadableStream<unknown>) {
  const reader = stream.getReader();
  while (!(await reader.read()).done);
}

/** Reads `stream` through its finish part, then cancels it, as a client that leaves. */
async function cancelAfterFinish(stream: ReadableStream<{ type: string }>) {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done || value.type === "finish") break;
  }
  await reader.cancel();
}

beforeEach(async () => {
  await query("DELETE FROM traces");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("traced", () => {
  it("records a call with its caller, tokens, cached tokens and dollars", async () => {
    const { text } = await withTrace(CHAT, () =>
      generateText({ model: traced(mock()), prompt: "Hello" }),
    );

    expect(text).toBe("Hi.");
    const [row] = await traces();
    expect(row).toMatchObject({
      ...CHAT,
      model: "claude-haiku-5-5",
      input: 1_000,
      output: 100,
      cached: 800,
      ok: true,
      error: null,
    });
    expect(row!.dollars).toBeCloseTo(dollarsOn("claude-haiku-5-5"), 12);
    expect(row!.ms).toBeGreaterThanOrEqual(0);
  });

  it("records a stream once, under the context it started in, even when it is read after", async () => {
    // The stream is read outside withTrace, where the store is gone, as a route's
    // response is read after its handler returns.
    const result = withTrace(CHAT, () =>
      streamText({
        model: traced(mock({ id: "claude-sonnet-5-5" })),
        prompt: "Hello",
      }),
    );
    expect(await result.text).toBe("Hi.");

    const rows = await traces();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      ...CHAT,
      model: "claude-sonnet-5-5",
      input: 1_000,
      output: 100,
      cached: 800,
      ok: true,
    });
    // Sonnet reads the cache at a twentieth of its input price.
    expect(rows[0]!.dollars).toBeCloseTo(dollarsOn("claude-sonnet-5-5"), 12);
  });

  it("records a call made outside withTrace under the caller unknown", async () => {
    await generateText({ model: traced(mock()), prompt: "Hello" });

    expect((await traces())[0]).toMatchObject({
      caller: "unknown",
      name: "unknown",
      prompt: "unknown",
    });
  });

  it("records a failing call as failed, and still throws", async () => {
    await expect(
      withTrace(CHAT, () =>
        traced(mock({ fail: "generate" })).doGenerate(PARAMS),
      ),
    ).rejects.toThrow("overloaded");

    expect(await traces()).toEqual([
      expect.objectContaining({
        ...CHAT,
        input: 0,
        output: 0,
        dollars: 0,
        ok: false,
        error: "overloaded",
      }),
    ]);
  });

  it("stores a failed call's error with labels where the personal data and keys were", async () => {
    const leak = new Error(
      "401 for sk-ant-api03-abcdefghijklmnop_QRST on behalf of ana@fieldstone.example, card 4111 1111 1111 1111, SSN 123-45-6789, phone (415) 555-0134, invoice 1234567812345678",
    );
    await expect(
      withTrace(CHAT, () =>
        traced(
          new MockLanguageModelV4({
            modelId: "claude-haiku-5-5",
            doGenerate: async () => {
              throw leak;
            },
          }),
        ).doGenerate(PARAMS),
      ),
    ).rejects.toBe(leak);

    const [row] = await traces();
    expect(row!.error).toBe(
      "401 for [key] on behalf of [email], card [card], SSN [ssn], phone [phone], invoice 1234567812345678",
    );
  });

  it("redacts a recorded error before cutting it to 1,000 characters, so a cut never leaves part of a key", async () => {
    const key = `ghp_${"a".repeat(40)}`;
    await recordTrace({
      ...CHAT,
      model: "claude-haiku-5-5",
      input: 0,
      output: 0,
      cached: 0,
      dollars: 0,
      ms: 1,
      ok: false,
      error: `${"x".repeat(990)} ${key}`,
    });
    const [row] = await traces();
    expect(row!.error).toBe(`${"x".repeat(990)} [key]`);
    expect(row!.error).not.toContain("ghp_");
  });

  it("records a stream whose doStream rejects as failed, and still throws", async () => {
    await expect(
      withTrace(CHAT, () =>
        traced(mock({ fail: "doStream" })).doStream(PARAMS),
      ),
    ).rejects.toThrow("connection refused");

    expect(await traces()).toEqual([
      expect.objectContaining({ ok: false, error: "connection refused" }),
    ]);
  });

  it("records a stream that carries an error part as failed at flush, and passes the part on", async () => {
    const { stream } = await withTrace(CHAT, () =>
      traced(mock({ fail: "part" })).doStream(PARAMS),
    );
    const parts: { type: string }[] = [];
    const reader = stream.getReader();
    for (
      let next = await reader.read();
      !next.done;
      next = await reader.read()
    ) {
      parts.push(next.value);
    }

    expect(parts.map((part) => part.type)).toContain("error");
    expect(await traces()).toEqual([
      expect.objectContaining({
        ...CHAT,
        input: 1_000,
        cached: 800,
        ok: false,
        error: "cut off",
      }),
    ]);
  });

  it("records a stream its reader cancels, once", async () => {
    const { stream } = await withTrace(CHAT, () =>
      traced(mock()).doStream(PARAMS),
    );
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel();

    expect(await traces()).toEqual([
      expect.objectContaining({
        ok: false,
        error: "The stream was cancelled.",
      }),
    ]);
  });

  it.each([
    [
      "as complete, with its tokens",
      undefined,
      { ok: true, input: 1_000, cached: 800, error: null },
    ],
    [
      "as failed when it carried an error part",
      "part" as const,
      { ok: false, input: 1_000, error: "cut off" },
    ],
  ])(
    "records a stream its reader cancels after the finish part %s",
    async (_, fail, row) => {
      const { stream } = await withTrace(CHAT, () =>
        traced(mock({ fail })).doStream(PARAMS),
      );
      await cancelAfterFinish(stream);

      expect(await traces()).toEqual([expect.objectContaining(row)]);
    },
  );

  it("records a stream whose error part carries no error as failed", async () => {
    const { stream } = await withTrace(CHAT, () =>
      traced(mock({ fail: "empty part" })).doStream(PARAMS),
    );
    await drain(stream);

    expect(await traces()).toEqual([
      expect.objectContaining({
        ok: false,
        error: "The stream carried an error.",
      }),
    ]);
  });

  it("returns a successful call even when its usage can't be priced, logging the failure", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await withTrace(CHAT, () =>
      traced(mock({ usage: {} as never })).doGenerate(PARAMS),
    );

    expect(result.content).toEqual([{ type: "text", text: "Hi." }]);
    expect(String(log.mock.calls[0]![0])).toContain("Tracing failed");
  });

  it("never fails the call when tracing fails: it logs, and the reply still goes out", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await asOwner(() => query("ALTER TABLE traces RENAME TO traces_away"));
    try {
      const { text } = await withTrace(CHAT, () =>
        generateText({ model: traced(mock()), prompt: "Hello" }),
      );
      const streamed = withTrace(CHAT, () =>
        streamText({ model: traced(mock()), prompt: "Hello" }),
      );

      expect(text).toBe("Hi.");
      expect(await streamed.text).toBe("Hi.");
      expect(log).toHaveBeenCalledTimes(2);
      expect(String(log.mock.calls[0]![0])).toContain("Tracing failed");
    } finally {
      await asOwner(() => query("ALTER TABLE traces_away RENAME TO traces"));
    }
  });

  it("rejects an empty caller before running anything", () => {
    const fn = vi.fn();
    expect(() => withTrace({ ...CHAT, caller: " " }, fn)).toThrow();
    expect(fn).not.toHaveBeenCalled();
  });

  it("reads a stream to the end without changing its parts", async () => {
    const { stream } = await traced(mock()).doStream(PARAMS);
    await drain(stream);
    expect(await traces()).toHaveLength(1);
  });
});

describe("traceSummary", () => {
  function trace(overrides: Partial<Trace>): Trace {
    return {
      caller: "visitor-1",
      name: "chat",
      prompt: "chat-v1",
      model: "claude-haiku-5-5",
      input: 100,
      output: 10,
      cached: 0,
      dollars: 0.01,
      ms: 100,
      ok: true,
      error: null,
      ...overrides,
    };
  }

  it("adds up the last hours: totals, latency percentiles, spend by caller and by prompt, and the latest calls", async () => {
    await recordTrace(trace({ ms: 100, cached: 50, dollars: 0.01 }));
    await recordTrace(trace({ ms: 200, dollars: 0.02 }));
    await recordTrace(
      trace({ caller: "api", prompt: "intake-v1", ms: 300, dollars: 0.03 }),
    );
    await recordTrace(
      trace({
        caller: "api",
        prompt: "intake-v1",
        ms: 400,
        dollars: 0,
        ok: false,
        error: "overloaded",
      }),
    );
    // A day and a half old: outside the window.
    await recordTrace(trace({ caller: "old", dollars: 5 }));
    await query(
      `UPDATE traces SET time = now() - interval '36 hours' WHERE caller = 'old'`,
    );

    const summary = await traceSummary(24);

    expect(summary).toMatchObject({ calls: 4, errors: 1, cached: 50 });
    expect(summary.dollars).toBeCloseTo(0.06, 12);
    // percentile_cont interpolates: the median of 100, 200, 300, 400 is 250, and the
    // 95th percentile is 300 + 0.85 × 100.
    expect(summary.p50).toBeCloseTo(250, 6);
    expect(summary.p95).toBeCloseTo(385, 6);

    expect(summary.byCaller).toEqual([
      { caller: "api", calls: 2, dollars: expect.closeTo(0.03, 12) },
      { caller: "visitor-1", calls: 2, dollars: expect.closeTo(0.03, 12) },
    ]);
    const callerTotal = summary.byCaller.reduce(
      (sum, row) => sum + row.dollars,
      0,
    );
    expect(callerTotal).toBeCloseTo(summary.dollars, 12);

    expect(summary.byPrompt).toEqual([
      {
        prompt: "chat-v1",
        calls: 2,
        dollars: expect.closeTo(0.03, 12),
        p50: 150,
        p95: expect.closeTo(195, 6),
      },
      {
        prompt: "intake-v1",
        calls: 2,
        dollars: expect.closeTo(0.03, 12),
        p50: 350,
        p95: expect.closeTo(395, 6),
      },
    ]);

    expect(summary.latest.map((row) => row.ms)).toEqual([400, 300, 200, 100]);
    expect(summary.latest[0]).toMatchObject({ ok: false, error: "overloaded" });
  });

  it("answers zeros and no latency for an empty window", async () => {
    expect(await traceSummary(24)).toEqual({
      calls: 0,
      errors: 0,
      dollars: 0,
      cached: 0,
      p50: null,
      p95: null,
      byCaller: [],
      byPrompt: [],
      latest: [],
    });
  });

  it("rejects a window that isn't a positive number of hours", async () => {
    await expect(traceSummary(0)).rejects.toThrow();
  });
});

describe("spend", () => {
  const row = (overrides: Partial<Trace>): Trace => ({
    caller: "routes",
    name: "routes/chat",
    prompt: "anthropic/small",
    model: "claude-haiku-5-5",
    input: 100,
    output: 10,
    cached: 0,
    dollars: 0.01,
    ms: 100,
    ok: true,
    error: null,
    ...overrides,
  });

  it("counts only the calls under the context since the moment: their calls, dollars and p95", async () => {
    await query("DELETE FROM traces");
    await recordTrace(row({ dollars: 0.5, ms: 9_000 }));
    // Before the moment, in another context's name, prompt or caller: none counts.
    await query(`UPDATE traces SET time = now() - interval '1 hour'`);
    const since = new Date();
    for (const ms of [100, 200, 300, 400]) {
      await recordTrace(row({ ms, dollars: 0.01 }));
    }
    await recordTrace(row({ name: "routes/judge", dollars: 1 }));
    await recordTrace(row({ prompt: "anthropic/large", dollars: 1 }));
    await recordTrace(row({ caller: "visitor-1", dollars: 1 }));

    const bill = await spend(
      { caller: "routes", name: "routes/chat", prompt: "anthropic/small" },
      since,
    );
    expect(bill.calls).toBe(4);
    expect(bill.dollars).toBeCloseTo(0.04, 10);
    // percentile_cont(0.95) over 100, 200, 300 and 400 ms.
    expect(bill.p95).toBeCloseTo(385, 6);
  });

  it("has no p95 with no calls, and a null prompt matches only a null prompt", async () => {
    await query("DELETE FROM traces");
    const since = new Date(Date.now() - 60_000);
    await recordTrace(row({}));
    expect(
      await spend(
        { caller: "routes", name: "routes/chat", prompt: null },
        since,
      ),
    ).toEqual({ calls: 0, dollars: 0, p95: null });
  });
});

describe("failovers", () => {
  const call = (overrides: Partial<Trace>): Trace => ({
    caller: "visitor-1",
    name: "chat",
    prompt: "workbot/system@1",
    model: "claude-sonnet-5-5",
    input: 100,
    output: 10,
    cached: 0,
    dollars: 0.01,
    ms: 100,
    ok: true,
    error: null,
    ...overrides,
  });
  const down = { ok: false, error: "Overloaded" };

  it("finds a failed call the next model took over, in the same context, within a minute", async () => {
    await query("DELETE FROM traces");
    // The failover: Sonnet failed, then Haiku answered the same chat.
    await recordTrace(call(down));
    await recordTrace(call({ model: "claude-haiku-5-5" }));
    // Not failovers: the same model again, the last model of the chain failing, and a
    // failure in one context followed by a call in another.
    await recordTrace(call({ name: "triage", ...down }));
    await recordTrace(call({ name: "triage" }));
    await recordTrace(call({ name: "summarize", ...down }));
    await recordTrace(call({ caller: "api", ...down }));
    await recordTrace(call({ caller: "eval", model: "claude-haiku-5-5" }));

    const found = await failovers(24);

    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      caller: "visitor-1",
      name: "chat",
      from: "claude-sonnet-5-5",
      to: "claude-haiku-5-5",
      error: "Overloaded",
    });
  });

  it("leaves out a next call over a minute later, and a failover outside the window", async () => {
    await query("DELETE FROM traces");
    await recordTrace(call(down));
    await query(`UPDATE traces SET time = now() - interval '2 minutes'`);
    await recordTrace(call({ model: "claude-haiku-5-5" }));
    await recordTrace(call({ caller: "old", ...down }));
    await recordTrace(call({ caller: "old", model: "claude-haiku-5-5" }));
    await query(
      `UPDATE traces SET time = time - interval '36 hours' WHERE caller = 'old'`,
    );

    expect(await failovers(24)).toEqual([]);
  });
});
