import { generateText, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { costOf } from "./providers";
import {
  recordTrace,
  traced,
  traceSummary,
  withTrace,
  type Trace,
} from "./tracing";

const CHAT = { tenant: "visitor-1", name: "chat", prompt: "chat-v1" };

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
}: { id?: string; fail?: "generate" | "doStream" | "part" } = {}) {
  return new MockLanguageModelV4({
    modelId: id,
    doGenerate: async () => {
      if (fail === "generate") throw new Error("overloaded");
      return {
        content: [{ type: "text", text: "Hi." }],
        ...FINISH,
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
            if (fail === "part") {
              controller.enqueue({
                type: "error",
                error: new Error("cut off"),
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
    `SELECT tenant, name, prompt, model, input, output, cached, dollars, ms, ok, error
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

beforeEach(async () => {
  await query("DELETE FROM traces");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("traced", () => {
  it("records a call with its tenant, tokens, cached tokens and dollars", async () => {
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

  it("records a call made outside withTrace under the tenant unknown", async () => {
    await generateText({ model: traced(mock()), prompt: "Hello" });

    expect((await traces())[0]).toMatchObject({
      tenant: "unknown",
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

  it("records a stream its reader cancels after the finish part as complete, with its tokens", async () => {
    const { stream } = await withTrace(CHAT, () =>
      traced(mock()).doStream(PARAMS),
    );
    const reader = stream.getReader();
    for (
      let next = await reader.read();
      !next.done;
      next = await reader.read()
    ) {
      if ((next.value as { type: string }).type === "finish") break;
    }
    await reader.cancel();

    expect(await traces()).toEqual([
      expect.objectContaining({
        ok: true,
        input: 1_000,
        cached: 800,
        error: null,
      }),
    ]);
  });

  it("records a stream with an error part as failed even when its reader cancels after the finish part", async () => {
    const { stream } = await withTrace(CHAT, () =>
      traced(mock({ fail: "part" })).doStream(PARAMS),
    );
    const reader = stream.getReader();
    for (
      let next = await reader.read();
      !next.done;
      next = await reader.read()
    ) {
      if ((next.value as { type: string }).type === "finish") break;
    }
    await reader.cancel();

    expect(await traces()).toEqual([
      expect.objectContaining({ ok: false, error: "cut off", input: 1_000 }),
    ]);
  });

  it("records a stream whose error part carries no error as failed", async () => {
    const model = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doStream: async () => ({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "error", error: undefined });
            controller.enqueue({ type: "finish", ...FINISH });
            controller.close();
          },
        }),
      }),
    });
    const { stream } = await withTrace(CHAT, () =>
      traced(model).doStream(PARAMS),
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
    const model = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async () => ({
        content: [{ type: "text", text: "Hi." }],
        finishReason: { unified: "stop", raw: undefined },
        // A malformed usage: no input or output details at all.
        usage: {} as never,
        warnings: [],
      }),
    });

    const result = await withTrace(CHAT, () =>
      traced(model).doGenerate(PARAMS),
    );

    expect(result.content).toEqual([{ type: "text", text: "Hi." }]);
    expect(String(log.mock.calls[0]![0])).toContain("Tracing failed");
  });

  it("never fails the call when tracing fails: it logs, and the reply still goes out", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await query("ALTER TABLE traces RENAME TO traces_away");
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
      await query("ALTER TABLE traces_away RENAME TO traces");
    }
  });

  it("rejects an empty tenant before running anything", () => {
    const fn = vi.fn();
    expect(() => withTrace({ ...CHAT, tenant: " " }, fn)).toThrow();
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
      tenant: "visitor-1",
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

  it("adds up the last hours: totals, latency percentiles, spend by tenant and by prompt, and the latest calls", async () => {
    await recordTrace(trace({ ms: 100, cached: 50, dollars: 0.01 }));
    await recordTrace(trace({ ms: 200, dollars: 0.02 }));
    await recordTrace(
      trace({ tenant: "api", prompt: "intake-v1", ms: 300, dollars: 0.03 }),
    );
    await recordTrace(
      trace({
        tenant: "api",
        prompt: "intake-v1",
        ms: 400,
        dollars: 0,
        ok: false,
        error: "overloaded",
      }),
    );
    // A day and a half old: outside the window.
    await recordTrace(trace({ tenant: "old", dollars: 5 }));
    await query(
      `UPDATE traces SET time = now() - interval '36 hours' WHERE tenant = 'old'`,
    );

    const summary = await traceSummary(24);

    expect(summary).toMatchObject({ calls: 4, errors: 1, cached: 50 });
    expect(summary.dollars).toBeCloseTo(0.06, 12);
    // percentile_cont interpolates: the median of 100, 200, 300, 400 is 250, and the
    // 95th percentile is 300 + 0.85 × 100.
    expect(summary.p50).toBeCloseTo(250, 6);
    expect(summary.p95).toBeCloseTo(385, 6);

    expect(summary.byTenant).toEqual([
      { tenant: "api", calls: 2, dollars: expect.closeTo(0.03, 12) },
      { tenant: "visitor-1", calls: 2, dollars: expect.closeTo(0.03, 12) },
    ]);
    const tenantTotal = summary.byTenant.reduce(
      (sum, row) => sum + row.dollars,
      0,
    );
    expect(tenantTotal).toBeCloseTo(summary.dollars, 12);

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
      byTenant: [],
      byPrompt: [],
      latest: [],
    });
  });

  it("rejects a window that isn't a positive number of hours", async () => {
    await expect(traceSummary(0)).rejects.toThrow();
  });
});
