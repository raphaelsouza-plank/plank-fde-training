import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { vi } from "vitest";

/**
 * A Slack app for the tests: its secrets, signed Events API requests, and a stand-in for
 * Slack's Web API on localhost that records each call and answers it as Slack would.
 * Nothing here reaches Slack.
 */

export const BOT_TOKEN = "xoxb-test-0000000000-abcdefghijkl";
export const SIGNING_SECRET = "test-signing-secret-0000000000000000";
export const BOT_USER = "UBOT000001";
export const TEAM = "T0000000001";
export const CHANNEL = "C0000000001";

/** The app's environment, pointing its Web API at `apiUrl`. */
export function slackApp(apiUrl: string) {
  vi.stubEnv("SLACK_BOT_TOKEN", BOT_TOKEN);
  vi.stubEnv("SLACK_SIGNING_SECRET", SIGNING_SECRET);
  vi.stubEnv("SLACK_API_URL", apiUrl);
}

/** Slack's signature of `body` at `timestamp` (seconds) under `secret`. */
export function slackSignature(
  body: string,
  timestamp: number,
  secret = SIGNING_SECRET,
): string {
  const mac = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`);
  return `v0=${mac.digest("hex")}`;
}

/**
 * An Events API request carrying `payload`, signed now unless `sign` says otherwise:
 * `false` for no signature, or the timestamp and secret to sign with.
 */
export function slackEvent(
  payload: unknown,
  sign: false | { timestamp?: number; secret?: string } = {},
): Request {
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (sign !== false) {
    const timestamp = sign.timestamp ?? Math.floor(Date.now() / 1000);
    headers["X-Slack-Request-Timestamp"] = String(timestamp);
    headers["X-Slack-Signature"] = slackSignature(body, timestamp, sign.secret);
  }
  return new Request("http://10.0.0.7:3000/api/webhooks/slack", {
    method: "POST",
    headers,
    body,
  });
}

let events = 0;

/**
 * A message event from `user` in the channel: a mention of the bot when `mention`,
 * in the thread under `threadTs` when given (else a new top-level message).
 */
export function message(
  user: string,
  text: string,
  {
    mention = false,
    threadTs,
    bot,
  }: { mention?: boolean; threadTs?: string; bot?: string } = {},
) {
  const ts = `1767225600.${String(++events).padStart(6, "0")}`;
  return {
    token: "unused",
    team_id: TEAM,
    api_app_id: "A0000000001",
    type: "event_callback",
    event_id: `Ev${String(events).padStart(9, "0")}`,
    event_time: Math.floor(Date.now() / 1000),
    event: {
      type: mention ? "app_mention" : "message",
      user,
      text: mention ? `<@${BOT_USER}> ${text}` : text,
      ts,
      channel: CHANNEL,
      channel_type: "channel",
      ...(threadTs ? { thread_ts: threadTs } : {}),
      // Another bot or app posting: Slack names its bot id.
      ...(bot ? { bot_id: bot, subtype: "bot_message" } : {}),
      event_ts: ts,
    },
  };
}

/** One call the stand-in took: the Web API method and its arguments. */
export type SlackCall = { method: string; args: Record<string, unknown> };

/** The stand-in for Slack's Web API, at `url`; `calls` holds each call it took. */
export async function slackStandIn() {
  const calls: SlackCall[] = [];
  let posted = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const method = (request.url ?? "").replace(/^\/api\//, "").split("?")[0]!;
      const args: Record<string, unknown> = request.headers[
        "content-type"
      ]?.includes("json")
        ? JSON.parse(body || "{}")
        : Object.fromEntries(new URLSearchParams(body));
      calls.push({ method, args });
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify(answer(method, args)));
    });
  });
  const answer = (method: string, args: Record<string, unknown>) => {
    switch (method) {
      case "auth.test":
        return { ok: true, user_id: BOT_USER, user: "bot", team_id: TEAM };
      case "users.info":
        return {
          ok: true,
          user: { id: args.user, name: "someone", real_name: "Someone" },
        };
      case "chat.postMessage": {
        const ts = `1767229200.${String(++posted).padStart(6, "0")}`;
        return { ok: true, channel: args.channel, ts, message: { ts } };
      }
      default:
        return { ok: true };
    }
  };
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    /** The messages the bot posted, in order. */
    posts: () => calls.filter((call) => call.method === "chat.postMessage"),
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
