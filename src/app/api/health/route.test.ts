import { connection } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET } from "./route";

// connection() needs a live Next.js request; outside one, stub it out and only check
// that the handler waits on it.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

vi.mock("@/lib/config", () => ({
  config: { environment: "preview", version: "abc1234" },
}));

describe("GET /api/health", () => {
  it("reports ok with the environment and version from config", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "ok",
      environment: "preview",
      version: "abc1234",
      timestamp: expect.any(String),
    });
  });

  it("returns an ISO 8601 timestamp", async () => {
    const { timestamp } = await (await GET()).json();

    expect(new Date(timestamp).toISOString()).toBe(timestamp);
  });

  it("is never cached", async () => {
    const response = await GET();

    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("waits for a request so it is not prerendered at build time", async () => {
    await GET();

    expect(connection).toHaveBeenCalled();
  });
});
