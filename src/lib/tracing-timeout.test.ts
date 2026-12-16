import { afterEach, describe, expect, it, vi } from "vitest";

import { RECORD_TIMEOUT_MS, recordTrace } from "./tracing";

// A database that never answers.
vi.mock("./db", () => ({ query: () => new Promise(() => {}) }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("recordTrace on a database that hangs", () => {
  it("stops waiting after RECORD_TIMEOUT_MS and logs it, so the call goes on", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    let done = false;
    const recording = recordTrace({
      tenant: "visitor-1",
      name: "chat",
      prompt: "chat-v1",
      model: "claude-haiku-5-5",
      input: 1,
      output: 1,
      cached: 0,
      dollars: 0,
      ms: 1,
      ok: true,
      error: null,
    }).then(() => {
      done = true;
    });

    await vi.advanceTimersByTimeAsync(RECORD_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await recording;

    expect(done).toBe(true);
    expect(String(log.mock.calls[0]![0])).toContain(
      `Tracing took over ${RECORD_TIMEOUT_MS} ms`,
    );
  });
});
