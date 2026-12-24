import { InngestTestEngine } from "@inngest/test";
import { afterEach, describe, expect, it, vi } from "vitest";

import { syncTicketsJob } from "./sync-tickets";

afterEach(() => vi.unstubAllEnvs());

describe("sync-tickets", () => {
  it("does nothing and calls nothing without GITHUB_TOKEN and GITHUB_REPO", async () => {
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GITHUB_REPO", "");
    const fetch = vi.spyOn(globalThis, "fetch");
    const t = new InngestTestEngine({ function: syncTicketsJob });

    const { result } = await t.execute({
      events: [{ name: "tickets/sync-requested", data: {} }],
    });

    expect(result).toEqual({ skipped: true });
    expect(fetch).not.toHaveBeenCalled();
  });
});
