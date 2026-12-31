import { tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  OUT_OF_TIME,
  RETRY_ANSWER,
  runAgent,
  type AgentToolCall,
} from "./agent";

type Part =
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: string };

/** One scripted reply: the model's words and tool calls, and the tokens it used. */
type Turn = {
  parts: Part[];
  input?: number;
  output?: number;
  /** Input tokens read from Anthropic's prompt cache, out of `input`. */
  cacheRead?: number;
  /** Milliseconds this reply takes, in place of the model's `delay`. */
  delay?: number;
  /** Why the reply ended; by default "tool-calls" with calls, else "stop". */
  finish?: "stop" | "length" | "tool-calls";
};

const say = (text: string): Part => ({ type: "text", text });
let ids = 0;
const call = (toolName: string, input: unknown): Part => ({
  type: "tool-call",
  toolCallId: `call-${ids++}`,
  toolName,
  input: JSON.stringify(input),
});

/**
 * A scripted model: each call answers with the next turn of `script`, the last one
 * repeating. `delay` makes each answer wait, in milliseconds.
 */
function scripted(script: Turn[], { id = "claude-haiku-5-5", delay = 0 } = {}) {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: id,
    doGenerate: async ({ abortSignal }) => {
      const turn = script[Math.min(next++, script.length - 1)]!;
      const wait = turn.delay ?? delay;
      if (wait) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, wait);
          abortSignal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          });
        });
      }
      const calls = turn.parts.some((part) => part.type === "tool-call");
      return {
        content: turn.parts,
        finishReason: {
          unified: turn.finish ?? (calls ? "tool-calls" : "stop"),
          raw: undefined,
        },
        usage: {
          inputTokens: {
            total: turn.input ?? 10,
            noCache: (turn.input ?? 10) - (turn.cacheRead ?? 0),
            cacheRead: turn.cacheRead,
            cacheWrite: undefined,
          },
          outputTokens: {
            total: turn.output ?? 5,
            text: turn.output ?? 5,
            reasoning: undefined,
          },
        },
        warnings: [],
      };
    },
  });
}

/** The tool message at the end of what the model was sent on call `n`. */
function toolMessageSentOn(model: MockLanguageModelV4, n: number) {
  const prompt = model.doGenerateCalls[n]!.prompt;
  const last = prompt.at(-1)!;
  expect(last.role).toBe("tool");
  return last.content as {
    type: string;
    toolCallId: string;
    toolName: string;
    output: { type: string; value: unknown };
  }[];
}

const tools = (lookup: (q: string) => Promise<string> | string) => ({
  lookup: tool({
    description: "Look a fact up.",
    inputSchema: z.object({ q: z.string() }),
    execute: async ({ q }) => lookup(q),
  }),
  finish: tool({
    description: "Ends the task with the answer.",
    inputSchema: z.object({ answer: z.string() }),
    execute: async () => "Done.",
  }),
});

const base = {
  system: "You investigate.",
  task: "What is the answer?",
  done: "finish",
};

describe("runAgent", () => {
  it("round-trips through a tool, then the done tool, and the model reads each result", async () => {
    const lookupCall = call("lookup", { q: "answer" });
    const model = scripted([
      { parts: [say("I'll look it up."), lookupCall] },
      { parts: [call("finish", { answer: "42" })] },
    ]);
    const thoughts: string[] = [];
    const calls: AgentToolCall[] = [];

    const result = await runAgent({
      ...base,
      model,
      tools: tools(() => "The answer is 42."),
      on: { thought: (t) => thoughts.push(t), tool: (c) => calls.push(c) },
    });

    expect(result.stopped).toBe("answered");
    expect(result.done).toEqual({ answer: "42" });
    expect(result.answer).toBe('{"answer":"42"}');
    expect(result.steps).toBe(2);

    // The tool message the model receives on its next step holds the call before it.
    const [sent] = toolMessageSentOn(model, 1);
    expect(sent).toMatchObject({
      type: "tool-result",
      toolCallId: (lookupCall as { toolCallId: string }).toolCallId,
      toolName: "lookup",
      output: { type: "text", value: "The answer is 42." },
    });

    expect(thoughts).toEqual(["I'll look it up."]);
    expect(
      calls.map(({ name, input, result, failed }) => ({
        name,
        input,
        result,
        failed,
      })),
    ).toEqual([
      {
        name: "lookup",
        input: { q: "answer" },
        result: "The answer is 42.",
        failed: false,
      },
      {
        name: "finish",
        input: { answer: "42" },
        result: "Done.",
        failed: false,
      },
    ]);
  });

  it("hands a failing tool back to the model as an error, and keeps going", async () => {
    const model = scripted([
      { parts: [call("lookup", { q: "answer" })] },
      { parts: [say("The database is down, so I can't tell.")] },
    ]);
    const calls: AgentToolCall[] = [];

    const result = await runAgent({
      ...base,
      model,
      tools: tools(() => {
        throw new Error("database down");
      }),
      on: { tool: (c) => calls.push(c) },
    });

    const [sent] = toolMessageSentOn(model, 1);
    expect(sent!.output).toEqual({
      type: "error-text",
      value: "database down",
    });
    expect(calls[0]).toMatchObject({
      name: "lookup",
      failed: true,
      result: "database down",
    });
    // The loop went on to a second step, where the model answered in text.
    expect(result).toMatchObject({
      stopped: "answered",
      answer: "The database is down, so I can't tell.",
      done: null,
      steps: 2,
    });
  });

  it("turns invalid calls into error results in one tool message, never an exception", async () => {
    const model = scripted([
      {
        parts: [
          call("nope", {}),
          call("lookup", { q: 7 }),
          call("lookup", { q: "ok" }),
        ],
      },
      { parts: [say("Recovered.")] },
    ]);
    const calls: AgentToolCall[] = [];

    const result = await runAgent({
      ...base,
      model,
      tools: tools(() => "fine"),
      on: { tool: (c) => calls.push(c) },
    });

    const sent = toolMessageSentOn(model, 1);
    expect(sent.map((part) => part.output.type)).toEqual([
      "error-text",
      "error-text",
      "text",
    ]);
    expect(String(sent[0]!.output.value)).toMatch(/nope/);
    expect(String(sent[1]!.output.value)).toMatch(/lookup/);
    expect(calls.map((c) => c.failed)).toEqual([true, true, false]);
    // One tool message for the step, right after the model's message.
    const prompt = model.doGenerateCalls[1]!.prompt;
    expect(prompt.filter((m) => m.role === "tool")).toHaveLength(1);
    expect(result.stopped).toBe("answered");
  });

  it("ends when the model answers in text, without the done tool", async () => {
    const model = scripted([{ parts: [say("It's 42.")] }]);
    const thought = vi.fn();
    const result = await runAgent({
      ...base,
      model,
      tools: tools(() => ""),
      on: { thought },
    });
    expect(result).toMatchObject({
      stopped: "answered",
      answer: "It's 42.",
      done: null,
      steps: 1,
    });
    // A final answer isn't a thought between tool calls.
    expect(thought).not.toHaveBeenCalled();
  });

  it("stops after limits.steps model calls (15 by default)", async () => {
    const forever = () =>
      scripted([{ parts: [call("lookup", { q: "again" })] }]);

    const three = await runAgent({
      ...base,
      model: forever(),
      tools: tools(() => "more"),
      limits: { steps: 3 },
    });
    expect(three).toMatchObject({ stopped: "steps", steps: 3, answer: null });

    const byDefault = await runAgent({
      ...base,
      model: forever(),
      tools: tools(() => "more"),
      limits: { dollars: 100 },
    });
    expect(byDefault).toMatchObject({ stopped: "steps", steps: 15 });
  });

  it("stops once the run has spent its dollars (10 cents by default)", async () => {
    // A million input tokens on Haiku: $0.10 in one step.
    const model = scripted([
      { parts: [call("lookup", { q: "again" })], input: 1_000_000 },
    ]);
    const result = await runAgent({
      ...base,
      model,
      tools: tools(() => "more"),
    });
    expect(result.stopped).toBe("dollars");
    expect(result.steps).toBe(1);
    expect(result.dollars).toBeCloseTo(0.1, 5);
  });

  it("prices a model it doesn't list as the most expensive one, so the limit still holds", async () => {
    // 20,000 output tokens at Opus's $20 per million: $0.40, past a $0.30 limit.
    const model = scripted(
      [{ parts: [call("lookup", { q: "x" })], output: 20_000 }],
      { id: "some-other-model" },
    );
    const result = await runAgent({
      ...base,
      model,
      tools: tools(() => "more"),
      limits: { dollars: 0.3 },
    });
    expect(result).toMatchObject({ stopped: "dollars", steps: 1 });
  });

  it("stops when the run is out of time, cutting a slow model call short", async () => {
    const model = scripted([{ parts: [call("lookup", { q: "x" })] }], {
      delay: 200,
    });
    const started = Date.now();
    const result = await runAgent({
      ...base,
      model,
      tools: tools(() => "more"),
      limits: { time: 50 },
    });
    expect(result.stopped).toBe("time");
    expect(Date.now() - started).toBeLessThan(190);
  });

  it("stops when a tool runs past the time limit, and tells the tool to stop", async () => {
    let signal: AbortSignal | undefined;
    const model = scripted([{ parts: [call("slow", {})] }]);
    const started = Date.now();
    const result = await runAgent({
      ...base,
      model,
      tools: {
        ...tools(() => ""),
        slow: tool({
          description: "Never finishes.",
          inputSchema: z.object({}),
          execute: (_input, options) => {
            signal = options.abortSignal;
            return new Promise<string>(() => {});
          },
        }),
      },
      limits: { time: 50 },
    });
    expect(result.stopped).toBe("time");
    expect(Date.now() - started).toBeLessThan(500);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signal?.aborted).toBe(true);
  });

  it("asks again when a reply is cut off at the token cap, or empty, instead of calling it an answer", async () => {
    const model = scripted([
      { parts: [say("The answer is a long story that")], finish: "length" },
      { parts: [] },
      { parts: [say("42.")] },
    ]);
    const result = await runAgent({ ...base, model, tools: tools(() => "") });

    expect(result).toMatchObject({
      stopped: "answered",
      answer: "42.",
      steps: 3,
    });
    for (const n of [1, 2]) {
      const last = model.doGenerateCalls[n]!.prompt.at(-1)!;
      expect(last.role).toBe("user");
      expect(JSON.stringify(last.content)).toContain(RETRY_ANSWER);
    }
  });

  it("throws at the start when the done tool isn't one of its tools", async () => {
    const model = scripted([{ parts: [say("Hi")] }]);
    await expect(
      runAgent({ ...base, done: "finsh", model, tools: tools(() => "") }),
    ).rejects.toThrow(/finsh/);
    expect(model.doGenerateCalls).toHaveLength(0);
  });

  it("caches the system prompt and the history, and prices cached input at a tenth", async () => {
    // A million input tokens on Haiku, all read from the cache: $0.01, not $0.10.
    const model = scripted([
      { parts: [say("Done.")], input: 1_000_000, cacheRead: 1_000_000 },
    ]);
    const result = await runAgent({ ...base, model, tools: tools(() => "") });
    expect(result.dollars).toBeCloseTo(0.01, 4);

    const prompt = model.doGenerateCalls[0]!.prompt;
    const cached = { anthropic: { cacheControl: { type: "ephemeral" } } };
    expect(prompt[0]).toMatchObject({
      role: "system",
      providerOptions: cached,
    });
    expect(prompt.at(-1)).toMatchObject({ providerOptions: cached });
  });

  describe("a run stopped by a limit hands back the work done so far", () => {
    /** The tool results in the messages a run handed back, in order. */
    const resultsIn = (messages: { role: string; content: unknown }[]) =>
      messages
        .filter((m) => m.role === "tool")
        .flatMap(
          (m) => m.content as { output: { type: string; value: unknown } }[],
        )
        .map((part) => part.output);

    it("by steps", async () => {
      let n = 0;
      const model = scripted([{ parts: [call("lookup", { q: "next" })] }]);
      const result = await runAgent({
        ...base,
        model,
        tools: tools(() => `fact ${++n}`),
        limits: { steps: 3 },
      });
      expect(result).toMatchObject({ stopped: "steps", steps: 3 });
      expect(resultsIn(result.messages)).toEqual([
        { type: "text", value: "fact 1" },
        { type: "text", value: "fact 2" },
        { type: "text", value: "fact 3" },
      ]);
      expect(result.dollars).toBeGreaterThan(0);
    });

    it("by dollars", async () => {
      const model = scripted([
        { parts: [call("lookup", { q: "a" })], input: 600_000 },
        { parts: [call("lookup", { q: "b" })], input: 600_000 },
      ]);
      const result = await runAgent({
        ...base,
        model,
        tools: tools((q) => `found ${q}`),
      });
      // $0.06 a step on Haiku: past $0.10 after the second.
      expect(result).toMatchObject({ stopped: "dollars", steps: 2 });
      expect(resultsIn(result.messages)).toEqual([
        { type: "text", value: "found a" },
        { type: "text", value: "found b" },
      ]);
    });

    it("by time, with a slow model call", async () => {
      // The first call answers at once; the second takes longer than the run has left.
      const model = scripted([
        { parts: [call("lookup", { q: "a" })] },
        { parts: [call("lookup", { q: "b" })], delay: 500 },
      ]);
      const started = Date.now();
      const result = await runAgent({
        ...base,
        model,
        tools: tools((q) => `found ${q}`),
        limits: { time: 100 },
      });
      expect(result).toMatchObject({ stopped: "time", steps: 1 });
      expect(Date.now() - started).toBeLessThan(400);
      expect(resultsIn(result.messages)).toEqual([
        { type: "text", value: "found a" },
      ]);
    });

    it("by time, with a slow tool: the call gets the time-limit error, and nothing outlives it", async () => {
      let signal: AbortSignal | undefined;
      const model = scripted([
        { parts: [call("lookup", { q: "a" })] },
        { parts: [call("lookup", { q: "b" }), call("slow", {})] },
      ]);
      const started = Date.now();
      const result = await runAgent({
        ...base,
        model,
        tools: {
          ...tools((q) => `found ${q}`),
          slow: tool({
            description: "Never finishes.",
            inputSchema: z.object({}),
            execute: (_input, options) => {
              signal = options.abortSignal;
              return new Promise<string>(() => {});
            },
          }),
        },
        limits: { time: 100 },
      });

      expect(result).toMatchObject({ stopped: "time", steps: 2 });
      expect(Date.now() - started).toBeLessThan(400);
      expect(signal?.aborted).toBe(true);
      // Every call has a result, so the messages are a conversation that can go on.
      expect(resultsIn(result.messages)).toEqual([
        { type: "text", value: "found a" },
        { type: "text", value: "found b" },
        { type: "error-text", value: OUT_OF_TIME },
      ]);
    });

    it("never starts a tool once the time is up, even later in the same step, and reports it unfinished", async () => {
      let started = 0;
      const seen: AgentToolCall[] = [];
      const model = scripted([
        { parts: [call("slowish", {}), call("record", {})] },
      ]);
      const result = await runAgent({
        ...base,
        model,
        tools: {
          ...tools(() => ""),
          // Holds the thread past the deadline, then finishes: its result arrives
          // before the deadline's timer can fire.
          slowish: tool({
            description: "Takes a while.",
            inputSchema: z.object({}),
            execute: async () => {
              const until = Date.now() + 150;
              while (Date.now() < until) {
                // busy
              }
              return "late";
            },
          }),
          record: tool({
            description: "Has a side effect.",
            inputSchema: z.object({}),
            execute: async () => {
              started += 1;
              return "recorded";
            },
          }),
        },
        limits: { time: 100 },
        on: { tool: (reported) => seen.push(reported) },
      });

      expect(result.stopped).toBe("time");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(started).toBe(0);
      // Each call is reported once: the finished one with its result, the other unfinished.
      expect(
        seen.map(({ name, result, failed }) => ({ name, result, failed })),
      ).toEqual([
        { name: "slowish", result: "late", failed: false },
        { name: "record", result: OUT_OF_TIME, failed: true },
      ]);
      // The first tool finished; the second was never started.
      expect(resultsIn(result.messages)).toEqual([
        { type: "text", value: "late" },
        { type: "error-text", value: OUT_OF_TIME },
      ]);
    });

    it("uses one deadline for the whole run, not one per call", async () => {
      // Each call takes 40ms, well under the limit alone; together they pass 100ms.
      const model = scripted([{ parts: [call("lookup", { q: "x" })] }], {
        delay: 40,
      });
      const result = await runAgent({
        ...base,
        model,
        tools: tools(() => "more"),
        limits: { time: 100 },
      });
      expect(result.stopped).toBe("time");
      expect(result.steps).toBeLessThanOrEqual(2);
    });
  });
});
