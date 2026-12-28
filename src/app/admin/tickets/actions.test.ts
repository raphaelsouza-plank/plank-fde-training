import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";

import { reconcileNow, syncNow } from "./actions";

const github = vi.hoisted(() => ({
  result: { pulled: 3 } as { pulled: number } | { skipped: true },
  reconciled: { pulled: 4, missed: 1, gone: 2 },
  fail: null as Error | null,
  calls: 0,
}));
vi.mock("@/lib/github", () => ({
  syncTickets: vi.fn(async () => {
    github.calls += 1;
    if (github.fail) throw github.fail;
    return github.result;
  }),
  reconcileTickets: vi.fn(async () => {
    github.calls += 1;
    if (github.fail) throw github.fail;
    return "skipped" in github.result ? github.result : github.reconciled;
  }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }),
}));

const SECRET = "tickets-secret-for-tests";

beforeEach(async () => {
  vi.stubEnv("CHAT_API_SECRET", SECRET);
  await query("DELETE FROM chat_requests");
  github.result = { pulled: 3 };
  github.fail = null;
  github.calls = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("syncNow", () => {
  it("pulls with the access key and says how many came", async () => {
    expect(await syncNow(SECRET)).toEqual({ error: null, pulled: 3 });
    expect(github.calls).toBe(1);
  });

  it("asks for the key, pulling nothing, without it or with a wrong one", async () => {
    for (const key of ["", "wrong-key"]) {
      expect(await syncNow(key)).toMatchObject({ needsKey: true });
    }
    expect(github.calls).toBe(0);
  });

  it("says when no repository is set up, and when the pull fails, without the error's text", async () => {
    github.result = { skipped: true };
    expect((await syncNow(SECRET)).error).toMatch(
      /GITHUB_TOKEN and GITHUB_REPO/,
    );
    github.fail = new Error("401 Bad credentials for token ghp_secret");
    const failed = await syncNow(SECRET);
    expect(failed.error).toMatch(/The copy is unchanged/);
    expect(failed.error).not.toContain("ghp_secret");
  });
});

describe("reconcileNow", () => {
  it("reconciles with the access key and says how many came, were missed and are gone", async () => {
    expect(await reconcileNow(SECRET)).toEqual({
      error: null,
      pulled: 4,
      missed: 1,
      gone: 2,
    });
    expect(github.calls).toBe(1);
  });

  it("asks for the key, reconciling nothing, without it", async () => {
    expect(await reconcileNow("")).toMatchObject({ needsKey: true });
    expect(github.calls).toBe(0);
  });

  it("says when no repository is set up, and when it fails, without the error's text", async () => {
    github.result = { skipped: true };
    expect((await reconcileNow(SECRET)).error).toMatch(/GITHUB_TOKEN/);
    github.fail = new Error("401 Bad credentials for token ghp_secret");
    const failed = await reconcileNow(SECRET);
    expect(failed.error).toMatch(/The copy is unchanged/);
    expect(failed.error).not.toContain("ghp_secret");
  });
});
