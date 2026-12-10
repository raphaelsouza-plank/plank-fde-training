import { connection } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";

import { GET, POST } from "./route";
import {
  ErrorResponseSchema,
  GetResponseSchema,
  PostResponseSchema,
} from "./types";

// connection() needs a live Next.js request; outside one, stub it out and only check
// that the handler waits on it.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));

const ENDPOINT = "http://localhost/api/requests";

const SECRET = "requests-secret-for-tests";

/** Posts `body` with the access key; `authorization` replaces the header. */
function post(body: unknown, authorization = `Bearer ${SECRET}`) {
  return POST(
    new Request(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authorization,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

// Every test starts from an empty list, with the access key set.
beforeEach(async () => {
  vi.stubEnv("CHAT_API_SECRET", SECRET);
  await query("DELETE FROM requests");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/requests", () => {
  it("returns an empty list when there are no requests", async () => {
    const response = await GET(new Request(ENDPOINT));

    expect(response.status).toBe(200);
    expect(GetResponseSchema.parse(await response.json())).toEqual({
      requests: [],
    });
  });

  it("returns every request, newest first", async () => {
    await post({ title: "First", team: "design" });
    await post({ title: "Second", team: "product", priority: "urgent" });

    const response = await GET(new Request(`${ENDPOINT}?ignored=yes`));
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
    const response = await GET(new Request(ENDPOINT));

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

    const list = GetResponseSchema.parse(
      await (await GET(new Request(ENDPOINT))).json(),
    );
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

    const list = GetResponseSchema.parse(
      await (await GET(new Request(ENDPOINT))).json(),
    );
    expect(list.requests).toEqual([]);
  });

  it("answers 400, not 500, when the body is not JSON", async () => {
    const response = await post("{ not json");
    const body = ErrorResponseSchema.parse(await response.json());

    expect(response.status).toBe(400);
    expect(body.issues[0]?.code).toBe("invalid_json");
  });
});

describe("POST /api/requests access", () => {
  const valid = { title: "Fix the login page", team: "engineering" };

  it("answers 401 without the access key, or with a wrong one, and stores nothing", async () => {
    for (const authorization of ["", "Bearer wrong", SECRET]) {
      const response = await post(valid, authorization);
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toBe(
        'Bearer realm="chat"',
      );
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      ErrorResponseSchema.parse(await response.json());
    }
    const list = GetResponseSchema.parse(
      await (await GET(new Request(ENDPOINT))).json(),
    );
    expect(list.requests).toHaveLength(0);
  });

  it("files the request with the key", async () => {
    expect((await post(valid)).status).toBe(201);
  });

  it("without a secret set, answers 503 outside development and is open on a local dev server", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("CHAT_API_SECRET", undefined);
    vi.stubEnv("NODE_ENV", "production");
    expect((await post(valid, "")).status).toBe(503);

    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", undefined);
    expect((await post(valid, "")).status).toBe(201);
  });
});
