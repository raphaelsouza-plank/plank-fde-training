import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EXPLAINER_LIMITS, explain } from "./explainer";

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
