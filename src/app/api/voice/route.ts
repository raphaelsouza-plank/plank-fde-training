import { NoObjectGeneratedError } from "ai";

import { type ApiWorkRequest } from "@/app/api/intake/types";
import { track } from "@/lib/analytics";
import { ModelError, modelFor } from "@/lib/routing";
import {
  CHAT_REQUESTS_PER_HOUR,
  checkChatAccess,
  clientIp,
  peekChatRequest,
  takeChatRequest,
  type ChatQuota,
} from "@/lib/chat-access";
import { readBody } from "@/lib/http";
import { InvalidTriageError } from "@/lib/intake";
import { type WorkRequest } from "@/lib/request-model";
import { voiceTurn, type VoiceTurn } from "@/lib/voice";
import { withTrace } from "@/lib/tracing";
import { visitorTenant } from "@/lib/visitor";

import {
  MAX_BODY_BYTES,
  PostRequestSchema,
  type ErrorResponse,
  type PostResponse,
} from "./types";
import { customer } from "@/lib/customer";

const headers = { "Cache-Control": "no-store" };

/**
 * WorkBot's next line in a voice call: POST /api/voice
 *
 * Takes `{ turns }`, the call so far (1 to 20 turns, each from the caller or WorkBot,
 * the last from the caller). The provider's small model writes the next line: a
 * question answers 200 with `{ say, done: false, request: null }`. Once it knows enough
 * (or has asked 2 questions), the caller's words go through intake, which files the
 * request: 201 with `{ say, done: true, request }`, `say` naming its title and team,
 * and `request_submitted` recorded with `channel: "voice"`. The browser ends the call
 * then, since another turn would file a second request.
 *
 * The same lock as intake: `Authorization: Bearer <CHAT_API_SECRET>` (401 without; with
 * no secret set, open on a local dev server and 503 elsewhere). Each served turn and each
 * wrong key counts against the client IP's hourly budget, shared with the chat, views
 * and intake (429 with Retry-After once it is used up).
 *
 * 400 for a bad body; 502 when the model's reply can't be used (a line that doesn't fit,
 * or a triage that isn't a valid request), and nothing is stored; 503 when the model or
 * the database can't be used.
 */
export async function POST(request: Request) {
  return withTrace(
    { tenant: await visitorTenant(), name: "voice", prompt: "voice-v1" },
    () => post(request),
  );
}

async function post(request: Request) {
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unconfigured") {
    console.error(
      "/api/voice: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return unavailable();
  }

  const ip = clientIp(request.headers);
  const peek = await quotaOr503(() => peekChatRequest(ip));
  if (peek instanceof Response) return peek;
  if (!peek.allowed) return limited(peek.retryAfterSeconds);
  if (access === "unauthorized") {
    // A wrong key counts, so keys can't be guessed without limit.
    const counted = await quotaOr503(() => takeChatRequest(ip));
    if (counted instanceof Response) return counted;
    return unauthorized();
  }

  const text = await readBody(request, MAX_BODY_BYTES);
  if (text === null) {
    return invalid([
      {
        code: "too_big",
        message: `The body can be at most ${MAX_BODY_BYTES / 1_000} KB.`,
        path: [],
      },
    ]);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return invalid([
      { code: "invalid_json", message: "Body must be valid JSON.", path: [] },
    ]);
  }
  const input = PostRequestSchema.safeParse(body);
  if (!input.success) return invalid(input.error.issues);

  let model;
  try {
    model = modelFor("chat");
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    console.error(`/api/voice: ${error.message}`);
    return unavailable();
  }

  // Counted once it is about to be served, since each turn spends model credit.
  const quota = await quotaOr503(() => takeChatRequest(ip));
  if (quota instanceof Response) return quota;
  if (!quota.allowed) return limited(quota.retryAfterSeconds);

  let turn: VoiceTurn;
  try {
    turn = await voiceTurn(input.data.turns, model);
  } catch (error) {
    if (
      error instanceof InvalidTriageError ||
      NoObjectGeneratedError.isInstance(error)
    ) {
      console.error(`/api/voice: ${error.message}`);
      return Response.json(
        {
          error: `${customer.assistant}'s answer couldn't be used. Try again.`,
          issues: (error instanceof InvalidTriageError
            ? error.issues
            : []) as ErrorResponse["issues"],
        } satisfies ErrorResponse,
        { status: 502, headers },
      );
    }
    console.error(`/api/voice: the turn failed: ${error}`);
    return unavailable();
  }

  const filed = turn.request;
  if (filed) {
    await track("request_submitted", {
      requestId: filed.id,
      team: filed.team,
      priority: filed.priority,
      channel: "voice",
    });
  }
  return Response.json(
    {
      say: turn.say,
      done: turn.done,
      request: filed ? toJson(filed) : null,
    } satisfies PostResponse,
    { status: filed ? 201 : 200, headers },
  );
}

/** The hour's budget, or a 503 when it can't be read. */
async function quotaOr503(
  read: () => Promise<ChatQuota>,
): Promise<ChatQuota | Response> {
  try {
    return await read();
  } catch (error) {
    console.error(`/api/voice: the request limit can't be checked: ${error}`);
    return unavailable();
  }
}

/** 401: no key, or the wrong one. */
function unauthorized() {
  return Response.json(
    {
      error: `Send ${customer.assistant}'s access key as Authorization: Bearer <key>.`,
      issues: [],
    } satisfies ErrorResponse,
    {
      status: 401,
      headers: { ...headers, "WWW-Authenticate": 'Bearer realm="chat"' },
    },
  );
}

/** 429: this IP used its hour's budget. */
function limited(retryAfterSeconds: number) {
  return Response.json(
    {
      error: `Too many tries: at most ${CHAT_REQUESTS_PER_HOUR} an hour, shared with the chat and views. Try again later.`,
      issues: [],
    } satisfies ErrorResponse,
    {
      status: 429,
      headers: { ...headers, "Retry-After": String(retryAfterSeconds) },
    },
  );
}

/** 503: the voice line can't run here right now; the detail is in the log. */
function unavailable() {
  return Response.json(
    {
      error: "The voice line is not available right now.",
      issues: [],
    } satisfies ErrorResponse,
    { status: 503, headers },
  );
}

/** Dates are not JSON: send createdAt as an ISO 8601 string. */
function toJson(request: WorkRequest): ApiWorkRequest {
  return { ...request, createdAt: request.createdAt.toISOString() };
}

function invalid(
  issues: { code: string; message: string; path: PropertyKey[] }[],
) {
  return Response.json(
    {
      error: "Invalid request",
      issues: issues as ErrorResponse["issues"],
    } satisfies ErrorResponse,
    { status: 400, headers },
  );
}
