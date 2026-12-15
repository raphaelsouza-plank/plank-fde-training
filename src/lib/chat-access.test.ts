import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CHAT_REQUESTS_PER_HOUR,
  chatRequestsLeft,
  checkChatAccess,
  clientIp,
  peekChatRequest,
  takeChatRequest,
} from "@/lib/chat-access";
import { query } from "@/lib/db";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("checkChatAccess", () => {
  beforeEach(() => {
    vi.stubEnv("CHAT_API_SECRET", "s3cret");
  });

  it("allows the secret as a Bearer token, in any case and spacing", () => {
    expect(checkChatAccess("Bearer s3cret")).toBe("allowed");
    expect(checkChatAccess("  bearer   s3cret ")).toBe("allowed");
  });

  it.each([
    ["no header", null],
    ["an empty header", ""],
    ["a wrong secret", "Bearer s3cre"],
    ["a longer secret", "Bearer s3cret-and-more"],
    ["the secret without Bearer", "s3cret"],
    ["another scheme", "Basic s3cret"],
  ])("refuses %s", (_, header) => {
    expect(checkChatAccess(header)).toBe("unauthorized");
  });

  it("without a secret, allows a local development server only", () => {
    vi.stubEnv("CHAT_API_SECRET", "  ");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", undefined);
    expect(checkChatAccess(null)).toBe("allowed");

    vi.stubEnv("VERCEL_ENV", "production");
    expect(checkChatAccess(null)).toBe("unconfigured");

    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", "production");
    expect(checkChatAccess(null)).toBe("unconfigured");
  });
});

describe("clientIp", () => {
  it("on Vercel, is the first x-forwarded-for entry, which Vercel's edge sets", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(
      clientIp(new Headers({ "x-forwarded-for": " 203.0.113.7 , 10.0.0.1" })),
    ).toBe("203.0.113.7");
  });

  it("elsewhere, ignores x-forwarded-for, which a caller could fake, for x-real-ip", () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    const headers = new Headers({
      "x-forwarded-for": "1.2.3.4",
      "x-real-ip": "198.51.100.2",
    });
    expect(clientIp(headers)).toBe("198.51.100.2");
    expect(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4" }))).toBe(
      "unknown",
    );
    expect(clientIp(new Headers())).toBe("unknown");
  });
});

describe("takeChatRequest", () => {
  const IP = "203.0.113.7";

  beforeEach(async () => {
    // The unit project runs against an in-memory database; every test starts empty.
    await query("DELETE FROM chat_requests");
  });

  /** Adds a request for IP made `minutes` ago. */
  const madeAgo = (minutes: number) =>
    query(
      `INSERT INTO chat_requests (ip, created_at) VALUES ($1, now() - make_interval(mins => $2))`,
      [IP, minutes],
    );

  it(`counts up to ${CHAT_REQUESTS_PER_HOUR} requests an hour per IP, then refuses`, async () => {
    for (let n = 0; n < CHAT_REQUESTS_PER_HOUR; n += 1) {
      expect(await takeChatRequest(IP, { purge: false })).toEqual({
        allowed: true,
      });
    }
    const refused = await takeChatRequest(IP);
    expect(refused.allowed).toBe(false);

    // A refused request isn't counted, and other IPs are unaffected.
    const [{ count }] = (await query(
      "SELECT count(*)::int AS count FROM chat_requests WHERE ip = $1",
      [IP],
    )) as [{ count: number }];
    expect(count).toBe(CHAT_REQUESTS_PER_HOUR);
    expect(await takeChatRequest("198.51.100.2")).toEqual({ allowed: true });
  });

  it("says when to retry: when the oldest request in the window leaves it", async () => {
    await madeAgo(30);
    for (let n = 1; n < CHAT_REQUESTS_PER_HOUR; n += 1) await madeAgo(1);

    const refused = await takeChatRequest(IP);
    expect(refused.allowed).toBe(false);
    if (refused.allowed) return;
    // 30 minutes left, give or take the test's own run time.
    expect(refused.retryAfterSeconds).toBeGreaterThan(29 * 60);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(30 * 60);
  });

  it("forgets requests older than an hour", async () => {
    for (let n = 0; n < CHAT_REQUESTS_PER_HOUR; n += 1) await madeAgo(61);
    expect(await takeChatRequest(IP, { purge: false })).toEqual({
      allowed: true,
    });
  });

  it("now and then deletes expired rows for every IP, not only the caller's", async () => {
    await madeAgo(61);
    await query(
      `INSERT INTO chat_requests (ip, created_at) VALUES ('198.51.100.9', now() - interval '2 hours'), ('198.51.100.9', now())`,
    );

    await takeChatRequest(IP, { purge: true });
    const rows = await query(
      "SELECT ip FROM chat_requests ORDER BY created_at",
    );
    // Only the two rows inside the hour are left.
    expect(rows.map((row) => row.ip)).toEqual(["198.51.100.9", IP]);
  });
});

describe("peekChatRequest", () => {
  const IP = "203.0.113.20";

  beforeEach(async () => {
    await query("DELETE FROM chat_requests");
  });

  it("says whether a request is left, without counting one", async () => {
    expect(await peekChatRequest(IP)).toEqual({ allowed: true });
    expect(await peekChatRequest(IP)).toEqual({ allowed: true });
    const [{ count }] = (await query(
      "SELECT count(*)::int AS count FROM chat_requests WHERE ip = $1",
      [IP],
    )) as [{ count: number }];
    expect(count).toBe(0);

    for (let n = 0; n < CHAT_REQUESTS_PER_HOUR; n += 1) {
      await takeChatRequest(IP, { purge: false });
    }
    const peek = await peekChatRequest(IP);
    expect(peek.allowed).toBe(false);
    if (!peek.allowed) expect(peek.retryAfterSeconds).toBeGreaterThan(3_500);
  });
});

describe("chatRequestsLeft", () => {
  const IP = "203.0.113.21";

  beforeEach(async () => {
    await query("DELETE FROM chat_requests");
  });

  it("counts down from the hour's budget to 0, counting nothing itself, and ignores other IPs and old rows", async () => {
    expect(await chatRequestsLeft(IP)).toBe(CHAT_REQUESTS_PER_HOUR);
    await takeChatRequest(IP, { purge: false });
    await takeChatRequest(IP, { purge: false });
    await takeChatRequest("198.51.100.1", { purge: false });
    await query(
      `INSERT INTO chat_requests (ip, created_at) VALUES ($1, now() - interval '2 hours')`,
      [IP],
    );
    expect(await chatRequestsLeft(IP)).toBe(CHAT_REQUESTS_PER_HOUR - 2);
    expect(await chatRequestsLeft(IP)).toBe(CHAT_REQUESTS_PER_HOUR - 2);

    for (let n = 0; n < CHAT_REQUESTS_PER_HOUR; n += 1) {
      await takeChatRequest(IP, { purge: false });
    }
    expect(await chatRequestsLeft(IP)).toBe(0);
  });
});
