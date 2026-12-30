import { connection } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { listRequests } from "@/lib/requests";

import { GET, POST } from "./route";
import {
  ErrorResponseSchema,
  MAX_BODY_BYTES,
  GetResponseSchema,
  PostResponseSchema,
} from "./types";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authorized: (await import("@/lib/fixtures/signed-in")).authorized,
}));

// connection() needs a live Next.js request; outside one, stub it out and only check
// that the handler waits on it.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

const ENDPOINT = "http://localhost/api/requests";

/** Posts `body` as JSON, with no Authorization header. */
function post(body: unknown) {
  return POST(
    new Request(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** Lists requests, with no Authorization header. */
function get(url = ENDPOINT) {
  return GET(new Request(url));
}

// Every test starts from an empty list and a fresh hourly budget.
beforeEach(async () => {
  await query("DELETE FROM requests");
  await query("DELETE FROM chat_requests");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/requests", () => {
  it("returns an empty list when there are no requests", async () => {
    const response = await get();

    expect(response.status).toBe(200);
    expect(GetResponseSchema.parse(await response.json())).toEqual({
      requests: [],
    });
  });

  it("returns every request, newest first", async () => {
    await post({ title: "First", team: "design" });
    await post({ title: "Second", team: "product", priority: "urgent" });

    const response = await get(`${ENDPOINT}?ignored=yes`);
    const { requests } = GetResponseSchema.parse(await response.json());

    expect(response.status).toBe(200);
    expect(requests.map((r) => r.title)).toEqual(["Second", "First"]);
    expect(requests[0]).toMatchObject({
      team: "product",
      priority: "urgent",
      status: "open",
    });
  });

  it("is never cached and is not prerendered at build time", async () => {
    const response = await get();

    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(connection).toHaveBeenCalled();
  });
});

describe("POST /api/requests", () => {
  it("stores a valid request and returns it with 201", async () => {
    const response = await post({
      title: "  Fix the login page ",
      details: "It times out.",
      team: "engineering",
      priority: "high",
    });
    const { request } = PostResponseSchema.parse(await response.json());

    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(request).toMatchObject({
      title: "Fix the login page",
      details: "It times out.",
      team: "engineering",
      priority: "high",
      status: "open",
    });

    const list = GetResponseSchema.parse(await (await get()).json());
    expect(list.requests).toEqual([request]);
  });

  it("applies the same defaults as the form", async () => {
    const response = await post({ title: "Fix it", team: "design" });
    const { request } = PostResponseSchema.parse(await response.json());

    expect(request.details).toBe("");
    expect(request.priority).toBe("medium");
  });

  it("answers 400 with the issues for an invalid body, and stores nothing", async () => {
    const response = await post({ title: "  ", team: "marketing" });
    const body = ErrorResponseSchema.parse(await response.json());

    expect(response.status).toBe(400);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(body.error).toBe("Invalid request");
    expect(body.issues.map((issue) => issue.path)).toEqual([
      ["title"],
      ["team"],
    ]);

    const list = GetResponseSchema.parse(await (await get()).json());
    expect(list.requests).toEqual([]);
  });

  it("answers 400 for a body over the limit, and stores nothing", async () => {
    // Valid fields plus an unknown one the schema would strip, so only the size refuses it.
    const response = await post({
      title: "Fix the login page",
      team: "engineering",
      padding: "x".repeat(MAX_BODY_BYTES),
    });
    const body = ErrorResponseSchema.parse(await response.json());

    expect(response.status).toBe(400);
    expect(body.issues[0]).toMatchObject({ code: "too_big", path: [] });
    expect(await listRequests()).toEqual([]);
  });

  it("answers 400, not 500, when the body is not JSON", async () => {
    const response = await post("{ not json");
    const body = ErrorResponseSchema.parse(await response.json());

    expect(response.status).toBe(400);
    expect(body.issues[0]?.code).toBe("invalid_json");
  });
});

describe("/api/requests access", () => {
  const valid = { title: "Fix the login page", team: "engineering" };

  it("files and lists for a caller with no Authorization header, on a deployment too", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await post(valid)).status).toBe(201);
    const list = GetResponseSchema.parse(await (await get()).json());
    expect(list.requests).toHaveLength(1);
  });

  it(`calls no model, so it takes no turn: more than ${CHAT_REQUESTS_PER_HOUR} calls an hour are served`, async () => {
    for (let i = 0; i <= CHAT_REQUESTS_PER_HOUR; i++) {
      expect((await post(valid)).status).toBe(201);
    }
    expect((await get()).status).toBe(200);
    const [row] = await query(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(row?.count).toBe(0);
  });
});
