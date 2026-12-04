import { describe, expect, inject, it } from "vitest";

// Runs against the real production build, so this catches what unit tests cannot:
// whether Next.js serves the route per request instead of a build-time snapshot.

const BASE_URL = inject("baseUrl");

describe("GET /api/health (production build)", () => {
  it("responds 200 with JSON and no-store", async () => {
    const response = await fetch(`${BASE_URL}/api/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      status: "ok",
      environment: "production",
      version: expect.any(String),
    });
  });

  it("runs on every request instead of serving a build-time snapshot", async () => {
    const first = await (await fetch(`${BASE_URL}/api/health`)).json();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await (await fetch(`${BASE_URL}/api/health`)).json();

    expect(second.timestamp).not.toBe(first.timestamp);
  });
});
