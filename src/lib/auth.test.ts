import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";

// The request's headers, which each test sets, and Next.js's interrupts as plain errors.
const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
}));

const {
  authorized,
  createUser,
  issueKey,
  permits,
  revokeKey,
  startSession,
  userOf,
} = await import("./auth");
const { ROLES, SESSION_COOKIE } = await import("./sign-in");
const { requireUser } = await import("./require-user");

const bearer = (key: string) => new Headers({ authorization: `Bearer ${key}` });
const cookie = (token: string) =>
  new Headers({ cookie: `a=1; ${SESSION_COOKIE}=${token}; b=2` });

beforeEach(async () => {
  await query("DELETE FROM users");
  request.headers = new Headers();
});

describe("keys", () => {
  it("are stored only as their sha256 hash, never in clear", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "admin",
    });
    const { key } = await issueKey(ana.id);

    expect(key).toMatch(/^wbk_[A-Za-z0-9_-]{43}$/);
    const rows = await query<{ hash: string }>("SELECT hash FROM keys");
    const { createHash } = await import("node:crypto");
    expect(rows).toEqual([
      { hash: createHash("sha256").update(key).digest("hex") },
    ]);
    const everything = JSON.stringify(
      await query("SELECT * FROM keys k JOIN users u ON u.id = k.user_id"),
    );
    expect(everything).not.toContain(key);
  });

  it("work side by side: a second key opens the same user as the first", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "employee",
    });
    const first = await issueKey(ana.id);
    const second = await issueKey(ana.id);

    expect(await userOf(bearer(first.key))).toEqual(ana);
    expect(await userOf(bearer(second.key))).toEqual(ana);
  });

  it("stop working once revoked, the other key going on", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "employee",
    });
    const first = await issueKey(ana.id);
    const second = await issueKey(ana.id);

    expect(await revokeKey(first.id)).toBe(true);
    expect(await revokeKey(first.id)).toBe(false);
    expect(await userOf(bearer(first.key))).toBeNull();
    expect(await userOf(bearer(second.key))).toEqual(ana);
  });

  it("find no user when malformed, unknown or not a key", async () => {
    for (const value of [
      "",
      "wbk_short",
      `wbk_${"A".repeat(43)}`,
      `wbs_${"A".repeat(43)}`,
      "Basic abc",
    ]) {
      expect(await userOf(bearer(value))).toBeNull();
    }
    expect(await userOf(new Headers())).toBeNull();
  });

  it("are refused for a user that doesn't exist", async () => {
    await expect(issueKey(crypto.randomUUID())).rejects.toThrow();
  });
});

describe("users", () => {
  it("are checked before they are stored", async () => {
    await expect(
      createUser({ name: " ", kind: "person", role: "admin" }),
    ).rejects.toThrow();
    await expect(
      // @ts-expect-error: a role that doesn't exist
      createUser({ name: "Bo", kind: "person", role: "owner" }),
    ).rejects.toThrow();
    expect(await query("SELECT * FROM users")).toEqual([]);
  });
});

describe("sessions", () => {
  it("open for 7 days from a live key, the token kept only as its hash", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "viewer",
    });
    const { key } = await issueKey(ana.id);
    const session = await startSession(key);

    expect(session?.token).toMatch(/^wbs_[A-Za-z0-9_-]{43}$/);
    const days =
      (session!.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(6.99);
    expect(days).toBeLessThanOrEqual(7);
    expect(JSON.stringify(await query("SELECT * FROM sessions"))).not.toContain(
      session!.token,
    );
    expect(await userOf(cookie(session!.token))).toEqual(ana);
  });

  it("don't open from a revoked, unknown or malformed key", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "viewer",
    });
    const { id, key } = await issueKey(ana.id);
    await revokeKey(id);

    expect(await startSession(key)).toBeNull();
    expect(await startSession(`wbk_${"B".repeat(43)}`)).toBeNull();
    expect(await startSession("not a key")).toBeNull();
    expect(await query("SELECT * FROM sessions")).toEqual([]);
  });

  it("end when their key is revoked", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "viewer",
    });
    const { id, key } = await issueKey(ana.id);
    const session = await startSession(key);

    await revokeKey(id);
    expect(await userOf(cookie(session!.token))).toBeNull();
  });

  it("end after 7 days", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "viewer",
    });
    const { key } = await issueKey(ana.id);
    const session = await startSession(key);

    await query("UPDATE sessions SET expires_at = now() - interval '1 second'");
    expect(await userOf(cookie(session!.token))).toBeNull();
  });

  it("are deleted once expired, at the next sign-in", async () => {
    const ana = await createUser({
      name: "Ana",
      kind: "person",
      role: "viewer",
    });
    const { key } = await issueKey(ana.id);
    await startSession(key);
    await query("UPDATE sessions SET expires_at = now() - interval '1 second'");

    await startSession(key);
    const rows = await query<{ live: boolean }>(
      "SELECT expires_at > now() AS live FROM sessions",
    );
    expect(rows).toEqual([{ live: true }]);
  });
});

describe("roles", () => {
  it("admit their own role and those above it, never one below", async () => {
    for (const [i, held] of ROLES.entries()) {
      const user = {
        id: crypto.randomUUID(),
        name: "X",
        kind: "person" as const,
        role: held,
      };
      for (const [j, needed] of ROLES.entries()) {
        expect(permits(user, needed), `${held} for ${needed}`).toBe(i >= j);
      }
    }
    expect(permits(null, "viewer")).toBe(false);
  });
});

describe("authorized, for routes", () => {
  it("answers 401 without a caller, 403 below the role, and the user otherwise", async () => {
    const viewer = await createUser({
      name: "Vi",
      kind: "person",
      role: "viewer",
    });
    const { key } = await issueKey(viewer.id);
    const call = (headers: Headers) =>
      authorized(new Request("http://x/api", { headers }), "employee");

    const none = (await call(new Headers())) as Response;
    expect(none.status).toBe(401);
    expect(none.headers.get("cache-control")).toBe("no-store");
    const low = (await call(bearer(key))) as Response;
    expect(low.status).toBe(403);

    await query("UPDATE users SET role = 'agent'");
    expect(await call(bearer(key))).toMatchObject({
      id: viewer.id,
      role: "agent",
    });
  });
});

describe("requireUser, for pages and actions", () => {
  it("sends no user to /sign-in, refuses a low role, and returns the user", async () => {
    await expect(requireUser("viewer")).rejects.toThrow("redirect /sign-in");

    const bo = await createUser({
      name: "Bo",
      kind: "service",
      role: "employee",
    });
    const { key } = await issueKey(bo.id);
    request.headers = bearer(key);
    await expect(requireUser("admin")).rejects.toThrow("forbidden");
    expect(await requireUser("employee")).toEqual(bo);
  });
});
