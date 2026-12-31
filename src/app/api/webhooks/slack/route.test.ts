import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import {
  message,
  slackApp,
  slackEvent,
  slackStandIn,
} from "@/lib/fixtures/slack";

import { POST } from "./route";
import { ErrorResponseSchema, UrlCheckResponseSchema } from "./types";

// The work after the response runs straight away, as Next.js would once it answered.
vi.mock("next/server", () => ({ after: (task: () => unknown) => task() }));

let slack: Awaited<ReturnType<typeof slackStandIn>>;
beforeAll(async () => {
  slack = await slackStandIn();
});
afterAll(() => slack.close());

describe("POST /api/webhooks/slack", () => {
  // First: once the bot is made, it is kept.
  it("answers 503 and does nothing without a Slack app", async () => {
    const response = await POST(slackEvent(message("U0ANA00001", "Hi")));
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    ErrorResponseSchema.parse(await response.json());
  });

  it("answers Slack's URL check with its challenge", async () => {
    slackApp(slack.url);
    const response = await POST(
      slackEvent({ type: "url_verification", challenge: "abc123", token: "x" }),
    );
    expect(response.status).toBe(200);
    expect(UrlCheckResponseSchema.parse(await response.json())).toEqual({
      challenge: "abc123",
    });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("refuses an unsigned event with 401, storing nothing and posting nothing", async () => {
    await query("DELETE FROM chat_state");
    const response = await POST(
      slackEvent(message("U0ANA00001", "Hi", { mention: true }), false),
    );
    expect(response.status).toBe(401);
    expect(await query("SELECT 1 FROM chat_state")).toEqual([]);
    expect(slack.posts()).toEqual([]);
  });

  it("refuses a body over 64 KB with 413 before checking it", async () => {
    const response = await POST(
      slackEvent(
        message("U0ANA00001", "x".repeat(70 * 1024), { mention: true }),
      ),
    );
    expect(response.status).toBe(413);
    ErrorResponseSchema.parse(await response.json());
  });
});
