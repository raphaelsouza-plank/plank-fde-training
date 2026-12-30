import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { track } from "@/lib/analytics";
import { ModelError } from "@/lib/routing";
import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { listRequests } from "@/lib/requests";

import { POST } from "./route";
import {
  ErrorResponseSchema,
  MAX_BODY_BYTES,
  PostResponseSchema,
} from "./types";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authorized: (await import("@/lib/fixtures/signed-in")).authorized,
}));

// The real intake, schema and database; only the model is the SDK's fake.
const model = vi.hoisted(() => ({
  current: null as unknown,
  asked: [] as unknown[],
}));
vi.mock("@/lib/routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/routing")>();
  return {
    ...actual,
    modelFor: (task: string) => {
      model.asked.push(task);
      if (model.current instanceof Error) throw model.current;
      return model.current;
    },
  };
});
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
// The real hourly budget, unless `budget.broken`: then it can't be read.
const budget = vi.hoisted(() => ({ broken: false }));
vi.mock("@/lib/chat-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat-access")>();
  const guard =
    <A extends unknown[], R>(read: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      if (budget.broken) throw new Error("the database is down");
      return read(...args);
    };
  return {
    ...actual,
    peekChatRequest: guard(actual.peekChatRequest),
    takeChatRequest: guard(actual.takeChatRequest),
  };
});

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A fake small model whose one answer is `json`, as a structured-output reply. */
function smallModel(json: unknown) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(json) }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
  });
}

const PRINTER = {
  title: "Third-floor printer jams on shipping labels",
  body: "The third-floor printer jams on every label sheet, even after two restarts.",
  team: "operations",
  priority: "high",
};

const EMAIL =
  "Hi team,\n\nThe third-floor printer keeps jamming on shipping labels.\n\nThanks,\nAna";

/** Posts `body` as JSON, with no Authorization header. */
function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/intake", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(async () => {
  budget.broken = false;
  await query("DELETE FROM requests");
  await query("DELETE FROM chat_requests");
  model.current = smallModel(PRINTER);
  model.asked = [];
  vi.mocked(track).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/intake", () => {
  it("triages the message on the small model and answers 201 with the request it filed", async () => {
    const response = await post({ message: EMAIL });

    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { request } = PostResponseSchema.parse(await response.json());
    expect(request).toMatchObject({
      title: PRINTER.title,
      details: PRINTER.body,
      team: "operations",
      priority: "high",
      status: "open",
    });
    expect(model.asked).toEqual(["triage"]);
    expect((await listRequests()).map((stored) => stored.id)).toEqual([
      request.id,
    ]);
  });

  it("records request_submitted with channel api, so the funnel counts it with the form", async () => {
    const response = await post({ message: EMAIL });
    const { request } = PostResponseSchema.parse(await response.json());

    expect(track).toHaveBeenCalledExactlyOnceWith("request_submitted", {
      requestId: request.id,
      team: "operations",
      priority: "high",
      channel: "api",
    });
  });

  it("answers 400 for a message under 10 or over 10,000 characters, before the model", async () => {
    for (const message of ["Too short", "x".repeat(10_001)]) {
      const response = await post({ message });
      const body = ErrorResponseSchema.parse(await response.json());

      expect(response.status).toBe(400);
      expect(body.issues[0]?.path).toEqual(["message"]);
    }
    expect((await post({ message: "x".repeat(10) })).status).toBe(201);
    expect(model.asked).toHaveLength(1);
  });

  it("answers 400 for a body that is missing the message, not JSON, or too big", async () => {
    const missing = ErrorResponseSchema.parse(
      await (await post({ text: EMAIL })).json(),
    );
    expect(missing.issues[0]?.path).toEqual(["message"]);

    const notJson = await post("{ not json");
    expect(notJson.status).toBe(400);
    expect(
      ErrorResponseSchema.parse(await notJson.json()).issues[0]?.code,
    ).toBe("invalid_json");

    const big = await post({ message: "x".repeat(MAX_BODY_BYTES) });
    expect(big.status).toBe(400);
    expect(ErrorResponseSchema.parse(await big.json()).issues[0]?.code).toBe(
      "too_big",
    );
    expect(model.asked).toHaveLength(0);
  });

  it("answers 502 and stores nothing when the triaged title is over 120 characters", async () => {
    model.current = smallModel({ ...PRINTER, title: "x".repeat(121) });

    const response = await post({ message: EMAIL });
    const body = ErrorResponseSchema.parse(await response.json());

    expect(response.status).toBe(502);
    expect(body.issues[0]?.path).toEqual(["title"]);
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("answers 502 and stores nothing when the reply doesn't fit the triage", async () => {
    model.current = smallModel({ ...PRINTER, team: "facilities" });

    const response = await post({ message: EMAIL });

    expect(response.status).toBe(502);
    ErrorResponseSchema.parse(await response.json());
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("answers 503 when the model can't be used or fails", async () => {
    model.current = new ModelError("The web chat needs ANTHROPIC_API_KEY.");
    expect((await post({ message: EMAIL })).status).toBe(503);

    model.current = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });
    const failed = await post({ message: EMAIL });
    expect(failed.status).toBe(503);
    ErrorResponseSchema.parse(await failed.json());
    expect(await listRequests()).toEqual([]);
  });
});

describe("/api/intake budget", () => {
  it("serves a caller with no Authorization header, on a deployment too", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await post({ message: EMAIL })).status).toBe(201);
  });

  it("counts each served message, and answers 429 with Retry-After once the hour is used, before the model", async () => {
    for (let i = 0; i < CHAT_REQUESTS_PER_HOUR; i++) {
      expect((await post({ message: EMAIL })).status).toBe(201);
    }
    const response = await post({ message: EMAIL });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    ErrorResponseSchema.parse(await response.json());
    expect(model.asked).toHaveLength(CHAT_REQUESTS_PER_HOUR);
    expect(await listRequests()).toHaveLength(CHAT_REQUESTS_PER_HOUR);
  });

  it("doesn't count a refused message: bad bodies leave the hour untouched", async () => {
    for (let i = 0; i < CHAT_REQUESTS_PER_HOUR + 2; i++) {
      expect((await post({ message: "short" })).status).toBe(400);
    }
    expect((await post({ message: EMAIL })).status).toBe(201);
  });

  it("answers 503 when the budget can't be read, and never reaches the model", async () => {
    budget.broken = true;
    const response = await post({ message: EMAIL });
    expect(response.status).toBe(503);
    ErrorResponseSchema.parse(await response.json());
    expect(model.asked).toHaveLength(0);
    expect(await listRequests()).toEqual([]);
  });
});
