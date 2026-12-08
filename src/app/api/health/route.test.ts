import { connection } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

// connection() needs a live Next.js request; outside one, stub it out and only check
// that the handler waits on it.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

vi.mock("@/lib/config", () => ({
  config: { environment: "preview", commit: "abc1234" },
}));

// Whether the database answers, set per test.
const database = vi.hoisted(() => ({ reachable: true }));
vi.mock("@/lib/health", () => ({
  isDatabaseReachable: vi.fn(async () => database.reachable),
}));

beforeEach(() => {
  database.reachable = true;
});

describe("GET /api/health", () => {
  it("returns exactly { status: 'ok', commit } from config", async () => {
    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({
      status: "ok",
      commit: "abc1234",
    });
  });

  it("answers 503 with { status: 'unavailable', commit } when the database is unreachable", async () => {
    database.reachable = false;

    const response = await GET();

    expect(response.status).toBe(503);
    expect(await response.json()).toStrictEqual({
      status: "unavailable",
      commit: "abc1234",
    });
  });

  it("is never cached, healthy or not", async () => {
    expect((await GET()).headers.get("Cache-Control")).toBe("no-store");

    database.reachable = false;
    expect((await GET()).headers.get("Cache-Control")).toBe("no-store");
  });

  it("waits for a request so it is not prerendered at build time", async () => {
    await GET();

    expect(connection).toHaveBeenCalled();
  });
});
