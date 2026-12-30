import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { track } from "@/lib/analytics";
import { ModelError } from "@/lib/routing";
import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { listRequests } from "@/lib/requests";

import { POST } from "./route";
import { ErrorResponseSchema, PostResponseSchema } from "./types";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  authorized: (await import("@/lib/fixtures/signed-in")).authorized,
}));

// The real voice turn, intake, schema and database; only the model is the SDK's fake.
const model = vi.hoisted(() => ({
  current: null as unknown,
  asked: [] as unknown[],
}));
// No visitor cookie: the calls are traced as api.
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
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

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A fake small model that answers each call with the next of `replies`, as JSON. */
function scripted(...replies: unknown[]) {
  const queue = [...replies];
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(queue.shift()) }],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
  });
}

const QUESTION = {
  say: "Which printer is it, and is anything waiting on it?",
  done: false,
};
const ENOUGH = { say: "", done: true };
const PRINTER = {
  title: "Second-floor label printer jams on every sheet",
  body: "The label printer by the shipping desk jams on every sheet; 40 orders ship at 4pm.",
  team: "operations",
  priority: "high",
};

const CALLER = {
  speaker: "caller",
  text: "The label printer keeps jamming.",
} as const;
const ANSWER = {
  speaker: "caller",
  text: "The one by the shipping desk, and 40 orders go out at 4pm.",
} as const;

/** Posts `body` as JSON, with no Authorization header. */
function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(async () => {
  await query("DELETE FROM requests");
  await query("DELETE FROM chat_requests");
  model.current = scripted(QUESTION);
  model.asked = [];
  vi.mocked(track).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("POST /api/voice", () => {
  it("answers 200 with WorkBot's question on the small model, and files nothing", async () => {
    const response = await post({ turns: [CALLER] });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(PostResponseSchema.parse(await response.json())).toEqual({
      say: QUESTION.say,
      done: false,
      request: null,
    });
    expect(model.asked).toEqual(["chat"]);
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("answers 201 once WorkBot knows enough: the request is filed, tracked, and the line names its title and team", async () => {
    model.current = scripted(ENOUGH, PRINTER);

    const response = await post({
      turns: [CALLER, { speaker: "workbot", text: QUESTION.say }, ANSWER],
    });

    expect(response.status).toBe(201);
    const body = PostResponseSchema.parse(await response.json());
    expect(body.done).toBe(true);
    expect(body.say).toContain(PRINTER.title);
    expect(body.say).toContain("Operations");
    expect(body.request).toMatchObject({
      title: PRINTER.title,
      team: "operations",
      priority: "high",
      status: "open",
    });
    expect((await listRequests()).map((stored) => stored.id)).toEqual([
      body.request!.id,
    ]);
    expect(track).toHaveBeenCalledExactlyOnceWith("request_submitted", {
      requestId: body.request!.id,
      team: "operations",
      priority: "high",
      channel: "voice",
    });
  });

  it("answers 400 for a call whose last turn is WorkBot's, an empty call, or a body that isn't JSON, before the model", async () => {
    const workbotLast = await post({
      turns: [CALLER, { speaker: "workbot", text: QUESTION.say }],
    });
    expect(workbotLast.status).toBe(400);
    expect(
      ErrorResponseSchema.parse(await workbotLast.json()).issues[0]?.path,
    ).toEqual(["turns"]);

    const empty = await post({ turns: [] });
    expect(empty.status).toBe(400);
    expect(
      ErrorResponseSchema.parse(await empty.json()).issues[0]?.path,
    ).toEqual(["turns"]);

    const blank = await post({ turns: [{ speaker: "caller", text: "  " }] });
    expect(
      ErrorResponseSchema.parse(await blank.json()).issues[0]?.path,
    ).toEqual(["turns", 0, "text"]);

    const notJson = await post("{ not json");
    expect(notJson.status).toBe(400);
    expect(
      ErrorResponseSchema.parse(await notJson.json()).issues[0]?.code,
    ).toBe("invalid_json");
    expect(model.asked).toHaveLength(0);
  });

  it("answers 502 and stores nothing when the triage isn't a valid request", async () => {
    model.current = scripted(ENOUGH, { ...PRINTER, title: "x".repeat(121) });

    const response = await post({ turns: [CALLER] });
    const body = ErrorResponseSchema.parse(await response.json());

    expect(response.status).toBe(502);
    expect(body.issues[0]?.path).toEqual(["title"]);
    expect(await listRequests()).toEqual([]);
    expect(track).not.toHaveBeenCalled();
  });

  it("answers 503 when the model can't be used or fails", async () => {
    model.current = new ModelError("The web chat needs ANTHROPIC_API_KEY.");
    expect((await post({ turns: [CALLER] })).status).toBe(503);

    model.current = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });
    const failed = await post({ turns: [CALLER] });
    expect(failed.status).toBe(503);
    ErrorResponseSchema.parse(await failed.json());
  });
});

describe("/api/voice budget", () => {
  it("serves a caller with no Authorization header, on a deployment too", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    expect((await post({ turns: [CALLER] })).status).toBe(200);
  });

  it("counts each served turn, and answers 429 with Retry-After once the hour is used, before the model", async () => {
    for (let i = 0; i < CHAT_REQUESTS_PER_HOUR; i++) {
      model.current = scripted(QUESTION);
      expect((await post({ turns: [CALLER] })).status).toBe(200);
    }
    const asked = model.asked.length;
    const response = await post({ turns: [CALLER] });
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    ErrorResponseSchema.parse(await response.json());
    expect(model.asked).toHaveLength(asked);
  });
});
