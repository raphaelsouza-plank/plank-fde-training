import { beforeEach, describe, expect, it } from "vitest";

import { CHAT_BURST } from "./chat-access";
import { allow, check, record, resetRateLimits } from "./rate-limit";

const LIMIT = { limit: 3, per: 60_000 };

beforeEach(resetRateLimits);

describe("allow", () => {
  it("allows the limit, refuses the next, and says when to try again", () => {
    for (const at of [0, 10_000, 20_000]) {
      expect(allow("a", LIMIT, at)).toEqual({ allowed: true });
    }
    expect(allow("a", LIMIT, 30_000)).toEqual({
      allowed: false,
      retryAfterSeconds: 30,
    });
  });

  it("doesn't count a refused call", () => {
    for (const at of [0, 1, 2]) allow("a", LIMIT, at);
    for (let at = 3; at < 50; at++) allow("a", LIMIT, at);
    // Only the first call has left the window: one more is allowed. Had the refused
    // calls counted, the window would still be full.
    expect(allow("a", LIMIT, 60_000)).toEqual({ allowed: true });
    expect(allow("a", LIMIT, 60_000).allowed).toBe(false);
  });

  it("lets a call in again once the oldest leaves the window", () => {
    for (const at of [0, 10_000, 20_000]) allow("a", LIMIT, at);
    expect(allow("a", LIMIT, 59_999).allowed).toBe(false);
    expect(allow("a", LIMIT, 60_001).allowed).toBe(true);
  });

  it("checks without counting, and records only when told", () => {
    for (let n = 0; n < 10; n++)
      expect(check("a", LIMIT, n).allowed).toBe(true);
    for (const at of [0, 1, 2]) record("a", at);
    expect(check("a", LIMIT, 3).allowed).toBe(false);
  });

  it("forgets the least recently used keys past 10,000, so made-up keys can't grow it without bound", () => {
    const ONE = { limit: 1, per: 60_000 };
    allow("first", ONE, 0);
    for (let n = 0; n < 10_000; n++) allow(`made-up-${n}`, ONE, 1);
    // The oldest key was dropped, so it starts again; a recent one still counts.
    expect(allow("first", ONE, 2).allowed).toBe(true);
    expect(allow("made-up-9999", ONE, 2).allowed).toBe(false);
  });

  it("keeps each key apart", () => {
    for (const at of [0, 1, 2]) allow("a", LIMIT, at);
    expect(allow("a", LIMIT, 3).allowed).toBe(false);
    expect(allow("b", LIMIT, 3).allowed).toBe(true);
  });

  it("holds the chat to 20 messages in 5 minutes", () => {
    for (let n = 0; n < 20; n++) {
      expect(allow("visitor", CHAT_BURST, n * 1000).allowed).toBe(true);
    }
    expect(allow("visitor", CHAT_BURST, 20_000)).toEqual({
      allowed: false,
      retryAfterSeconds: 280,
    });
  });
});
