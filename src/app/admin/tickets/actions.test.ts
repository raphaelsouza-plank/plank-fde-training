import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";

import { reconcileNow, syncNow } from "./actions";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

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

beforeEach(async () => {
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
  it("pulls for anyone, on a deployment too, and says how many came", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await syncNow()).toEqual({ error: null, pulled: 3 });
    expect(github.calls).toBe(1);
  });

  it("calls no model, so it takes no turn of the hourly budget", async () => {
    await syncNow();
    const [row] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(row?.count).toBe(0);
  });

  it("says when no repository is set up, and when the pull fails, without the error's text", async () => {
    github.result = { skipped: true };
    expect((await syncNow()).error).toMatch(/GITHUB_TOKEN and GITHUB_REPO/);
    github.fail = new Error("401 Bad credentials for token ghp_secret");
    const failed = await syncNow();
    expect(failed.error).toMatch(/The copy is unchanged/);
    expect(failed.error).not.toContain("ghp_secret");
  });
});

describe("reconcileNow", () => {
  it("reconciles and says how many came, were missed and are gone", async () => {
    expect(await reconcileNow()).toEqual({
      error: null,
      pulled: 4,
      missed: 1,
      gone: 2,
    });
    expect(github.calls).toBe(1);
  });

  it("says when no repository is set up, and when it fails, without the error's text", async () => {
    github.result = { skipped: true };
    expect((await reconcileNow()).error).toMatch(/GITHUB_TOKEN/);
    github.fail = new Error("401 Bad credentials for token ghp_secret");
    const failed = await reconcileNow();
    expect(failed.error).toMatch(/The copy is unchanged/);
    expect(failed.error).not.toContain("ghp_secret");
  });
});
