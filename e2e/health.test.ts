import { describe, expect, inject, it } from "vitest";

// Runs against the real production build, as the deployed app would.

const BASE_URL = inject("baseUrl");

describe("GET /api/health (production build)", () => {
  it("responds 200 with { status: 'ok', commit } and no-store", async () => {
    const response = await fetch(`${BASE_URL}/api/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    // Outside Vercel (CI, your machine) there is no commit SHA, so the fallback shows.
    expect(await response.json()).toStrictEqual({
      status: "ok",
      commit: "local",
    });
  });
});
