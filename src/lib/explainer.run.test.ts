import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EXPLAINER_LIMITS, explain, ExplainerError } from "./explainer";

// The real explainer with the SDK's query() replaced, so no process starts and no
// model is called; each test sets what the run does.
const sdk = vi.hoisted(() => ({
  run: null as
    null | ((options: Options) => AsyncGenerator<SDKMessage, void, unknown>),
  options: [] as Options[],
}));
vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>();
  return {
    ...actual,
    query: ({ options }: { options: Options }) => {
      sdk.options.push(options);
      return sdk.run!(options);
    },
  };
});

/** A result message, as the SDK ends a run with. */
function result(fields: Record<string, unknown>) {
  return { type: "result", ...fields } as unknown as SDKMessage;
}

afterEach(() => {
  vi.useRealTimers();
  sdk.options = [];
});

describe("explain", () => {
  it("returns the run's final text", async () => {
    sdk.run = async function* () {
      yield result({ subtype: "success", result: "APPROVED\nUp to $200." });
    };

    expect((await explain("Can I refund $250?")).text).toBe(
      "APPROVED\nUp to $200.",
    );
  });

  it("returns NOT APPROVED with the draft and the edits left", async () => {
    const text = "NOT APPROVED\nDraft…\n1. Say $200.";
    sdk.run = async function* () {
      yield result({ subtype: "success", result: text });
    };

    expect((await explain("Can I refund $250?")).text).toBe(text);
  });

  it("throws, rather than returning nothing, for a run that ends in an SDK error", async () => {
    for (const subtype of ["error_max_turns", "error_max_budget_usd"]) {
      sdk.run = async function* () {
        yield result({ subtype, errors: [] });
      };

      const failure = await explain("Can I refund $250?").catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(ExplainerError);
      expect((failure as Error).message).toContain(subtype);
    }
  });

  it("throws for a run with no result, or one that ends neither way", async () => {
    sdk.run = async function* () {};
    await expect(explain("Can I refund $250?")).rejects.toThrow(
      "ended without a result",
    );

    sdk.run = async function* () {
      yield result({ subtype: "success", result: "Up to $200, I think." });
    };
    await expect(explain("Can I refund $250?")).rejects.toThrow(
      "neither APPROVED nor NOT APPROVED",
    );
  });

  it("aborts the run at the deadline", async () => {
    vi.useFakeTimers();
    let aborted = false;
    sdk.run = async function* (options) {
      await new Promise<void>((resolve) =>
        options.abortController!.signal.addEventListener("abort", () => {
          aborted = true;
          resolve();
        }),
      );
      yield result({ subtype: "success", result: "APPROVED\nLate." });
    };

    const run = explain("Can I refund $250?");
    await vi.advanceTimersByTimeAsync(EXPLAINER_LIMITS.timeMs - 1);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(aborted).toBe(true);
  });
});
