import { InngestTestEngine } from "@inngest/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { createRequest } from "@/lib/requests";

import { reconcileJob, syncJob } from "./sync";

afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await query("DELETE FROM tickets");
  await query("DELETE FROM requests");
});

describe("sync-tickets", () => {
  it("runs its 3 steps, issues skipped and calling nothing without GITHUB_TOKEN and GITHUB_REPO", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GITHUB_REPO", "");
    const fetch = vi.spyOn(globalThis, "fetch");
    const request = await createRequest({
      title: "Printer jams on floor 2",
      details: "Every morning since Monday.",
      team: "operations",
      priority: "high",
    });
    // A request whose ticket was never written: the requests step brings it.
    await query("DELETE FROM tickets");
    const t = new InngestTestEngine({ function: syncJob });

    const { result, ctx } = await t.execute({
      events: [{ name: "tickets/sync-requested", data: {} }],
    });

    expect(result).toEqual({
      issues: { skipped: true },
      requests: 1,
      contacts: expect.any(Number),
    });
    expect(
      (ctx.step.run as unknown as ReturnType<typeof vi.fn>).mock.calls.map(
        (call) => call[0],
      ),
    ).toEqual(["issues", "requests", "contacts"]);
    expect(fetch).not.toHaveBeenCalled();
    const [row] = await query("SELECT id FROM tickets");
    expect(row?.id).toBe(`workbot#${request.id}`);
  });
});

describe("reconcile", () => {
  it("does nothing and calls nothing without GITHUB_TOKEN and GITHUB_REPO", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GITHUB_REPO", "");
    const fetch = vi.spyOn(globalThis, "fetch");
    const t = new InngestTestEngine({ function: reconcileJob });

    const { result } = await t.execute();

    expect(result).toEqual({ skipped: true });
    expect(fetch).not.toHaveBeenCalled();
  });
});
