import { after } from "next/server";

import { NO_STORE } from "@/lib/api-lock";
import { slackBot } from "@/lib/bot";
import { readBytes } from "@/lib/http";

import type { ErrorResponse } from "./types";

/** Slack's events are small; a body past this is refused before it is checked. */
const MAX_EVENT_BYTES = 64 * 1024;

/**
 * Slack's Events API: POST /api/webhooks/slack
 *
 * Served by the Chat SDK's Slack adapter (src/lib/bot.ts), which checks the signature
 * (X-Slack-Signature, HMAC-SHA256 over the timestamp and the raw body under
 * SLACK_SIGNING_SECRET, the timestamp within 5 minutes) before it reads anything: an
 * unsigned, altered or stale request is answered 401 and does nothing. A URL check is
 * answered with its challenge; an event with 200 at once, the bot answering after the
 * response (`after`). 503 when no Slack app is configured (SLACK_BOT_TOKEN and
 * SLACK_SIGNING_SECRET); 413 for a body over 64 KB.
 */
export async function POST(request: Request) {
  const bot = slackBot();
  if (!bot) {
    return error(503, "No Slack app is configured.");
  }
  const body = await readBytes(request, MAX_EVENT_BYTES);
  if (body === null) return error(413, "The request is too big.");

  // The adapter skips the signature for a socket-forwarded event, one with this header
  // and a secret it would read from the environment, past config.ts: nothing here
  // forwards socket events, so the header never reaches it.
  const headers = new Headers(request.headers);
  headers.delete("x-slack-socket-token");
  const response = await bot.webhooks.slack(
    new Request(request.url, {
      method: "POST",
      headers,
      body: new Uint8Array(body),
    }),
    { waitUntil: (task) => after(() => task) },
  );
  response.headers.set("Cache-Control", "no-store");
  return response;
}

function error(status: number, message: string): Response {
  return Response.json({ error: message, issues: [] } satisfies ErrorResponse, {
    status,
    headers: NO_STORE,
  });
}
