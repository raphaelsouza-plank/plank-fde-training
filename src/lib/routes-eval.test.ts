import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { EvalError } from "./eval-cases";
import {
  measureRoutes,
  rowContext,
  routesOptions,
  routesTable,
  type Measure,
} from "./routes-eval";
import { recordTrace, withTrace } from "./tracing";

beforeEach(async () => {
  await query("DELETE FROM traces");
});

describe("routesOptions", () => {
  it("measures every task on every provider once by default, or what the flags name", () => {
    expect(routesOptions([])).toEqual({
      tasks: ["chat", "extract", "triage"],
      providers: ["anthropic", "openai"],
      runs: 1,
    });
    expect(
      routesOptions([
        "--task",
        "triage",
        "--provider",
        "openai",
        "--runs",
        "2",
      ]),
    ).toEqual({ tasks: ["triage"], providers: ["openai"], runs: 2 });
  });

  it("refuses a flag it doesn't know, or a value out of range, before any call", () => {
    for (const args of [
      ["--task", "summarize"],
      ["--provider", "google"],
      ["--runs", "0"],
      ["--runs", "6"],
      ["--runs", "two"],
      ["--model", "x"],
      ["chat"],
    ]) {
      expect(() => routesOptions(args), args.join(" ")).toThrow(EvalError);
    }
  });
});

describe("measureRoutes", () => {
  const model = new MockLanguageModelV4();

  /** A measure that scores `scores` and bills each case run 0.01 dollars at 100 ms under its context. */
  const fakeMeasure = (scores: number[]) => {
    const calls: string[] = [];
    const measure: Measure = async (task, _model, ctx) => {
      calls.push(`${task} ${ctx.prompt}`);
      await withTrace(ctx, async () => {
        for (let i = 0; i < scores.length; i++) {
          await recordTrace({
            ...ctx,
            model: "claude-haiku-5-5",
            input: 10,
            output: 1,
            cached: 0,
            dollars: 0.01,
            ms: 100,
            ok: true,
            error: null,
          });
        }
      });
      return scores;
    };
    return { measure, calls };
  };

  it("fills a row per task, provider and size, its bill from the traces, and “no key” without one", async () => {
    const { measure, calls } = fakeMeasure([1, 0.5]);
    const modelOf = vi.fn(() => model);
    const rows = await measureRoutes({
      options: {
        tasks: ["triage"],
        providers: ["anthropic", "openai"],
        runs: 1,
      },
      hasKey: (provider) => provider === "anthropic",
      modelOf,
      measure,
      since: new Date(Date.now() - 1_000),
    });

    expect(rows).toEqual([
      {
        task: "triage",
        provider: "anthropic",
        size: "small",
        measures: {
          model: "claude-haiku-5-5",
          score: 0.75,
          dollars: 0.02,
          perCase: 0.01,
          p95: 100,
        },
      },
      {
        task: "triage",
        provider: "anthropic",
        size: "large",
        measures: {
          model: "claude-sonnet-5-5",
          score: 0.75,
          dollars: 0.02,
          perCase: 0.01,
          p95: 100,
        },
      },
      {
        task: "triage",
        provider: "openai",
        size: "small",
        measures: "no key",
      },
      {
        task: "triage",
        provider: "openai",
        size: "large",
        measures: "no key",
      },
    ]);
    // A provider without a key makes no call at all.
    expect(calls).toEqual(["triage anthropic/small", "triage anthropic/large"]);
    expect(modelOf).toHaveBeenCalledTimes(2);

    expect(routesTable(rows).split("\n")).toEqual([
      "| Task | Provider | Size | Model | Score | Cost a case | p95 |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      "| triage | anthropic | small | claude-haiku-5-5 | 0.75 | $0.0100 | 0.1 s |",
      "| triage | anthropic | large | claude-sonnet-5-5 | 0.75 | $0.0100 | 0.1 s |",
      "| triage | openai | small | — | no key |  |  |",
      "| triage | openai | large | — | no key |  |  |",
    ]);
  });

  it("gives the Anthropic rows “no key” too when its key is missing, with no call", async () => {
    const { measure, calls } = fakeMeasure([1]);
    const rows = await measureRoutes({
      options: { tasks: ["chat"], providers: ["anthropic"], runs: 1 },
      hasKey: () => false,
      modelOf: () => model,
      measure,
      since: new Date(),
    });
    expect(rows.map((row) => row.measures)).toEqual(["no key", "no key"]);
    expect(calls).toEqual([]);
  });

  it("measures each case set once a run, and scores over every run", async () => {
    const { measure, calls } = fakeMeasure([1, 0]);
    const [row] = await measureRoutes({
      options: { tasks: ["extract"], providers: ["anthropic"], runs: 2 },
      hasKey: () => true,
      modelOf: () => model,
      measure,
      since: new Date(Date.now() - 1_000),
    });
    expect(calls.slice(0, 2)).toEqual([
      "extract anthropic/small",
      "extract anthropic/small",
    ]);
    expect(row!.measures).toMatchObject({
      score: 0.5,
      dollars: 0.04,
      perCase: 0.01,
    });
  });

  it("fails the run on any other failure, and on a set that scored nothing", async () => {
    const options = {
      tasks: ["chat"],
      providers: ["anthropic"],
      runs: 1,
    } as const;
    await expect(
      measureRoutes({
        options,
        hasKey: () => true,
        modelOf: () => model,
        since: new Date(),
        measure: async () => {
          throw new Error("The judge's answer isn't a score.");
        },
      }),
    ).rejects.toThrow("The judge's answer isn't a score.");
    await expect(
      measureRoutes({
        options,
        hasKey: () => true,
        modelOf: () => model,
        since: new Date(),
        measure: async () => [],
      }),
    ).rejects.toThrow("chat on anthropic/small scored no case.");
    // Fewer traced calls than cases: a lost trace write fails the run.
    await expect(
      measureRoutes({
        options,
        hasKey: () => true,
        modelOf: () => model,
        since: new Date(),
        measure: async () => [1],
      }),
    ).rejects.toThrow("chat on anthropic/small billed 0 calls for 1 cases.");
    const { measure: partly } = fakeMeasure([1]);
    await expect(
      measureRoutes({
        options,
        hasKey: () => true,
        modelOf: () => model,
        since: new Date(Date.now() - 1_000),
        measure: async (...args) => [...(await partly(...args)), 1],
      }),
    ).rejects.toThrow("billed 1 calls for 2 cases.");
  });

  it("bills each row under the routes tenant, by task and route", () => {
    expect(rowContext("extract", "anthropic/large")).toEqual({
      tenant: "routes",
      name: "routes/extract",
      prompt: "anthropic/large",
    });
  });
});
