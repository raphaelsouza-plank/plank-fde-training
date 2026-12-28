import { NoObjectGeneratedError } from "ai";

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
import { intake, InvalidTriageError } from "@/lib/intake";
import { type WorkRequest } from "@/lib/request-model";
import { API_TENANT, withTrace } from "@/lib/tracing";

import {
  MAX_BODY_BYTES,
  PostRequestSchema,
  type ApiWorkRequest,
  type ErrorResponse,
  type PostResponse,
} from "./types";
import { customer } from "@/lib/customer";

const headers = { "Cache-Control": "no-store" };

/**
 * File a request from a message: POST /api/intake
 *
 * Takes `{ message }`, 10 to 10,000 characters written in free form, such as an email
 * with its greeting and sign-off. The provider's small model triages it into a title,
 * details, a team and a priority; the request schema validates that, and the request is
 * stored. Responds 201 with `{ request }`, and records `request_submitted` with
 * `channel: "api"`, so the intake funnel counts it alongside the form.
 *
 * The same lock as the requests API: `Authorization: Bearer <CHAT_API_SECRET>` (401
 * without; with no secret set, open on a local dev server and 503 elsewhere). Each
 * served message and each wrong key counts against the client IP's hourly budget,
 * shared with the chat and views (429 with Retry-After once it is used up).
 *
 * 400 for a bad body; 502 when the model's reply isn't a valid request (a reply that
 * doesn't fit the triage, or a title over 120 characters), and nothing is stored; 503
 * when the model or the database can't be used, or the triage takes over 30 seconds.
 */
export async function POST(request: Request) {
  return withTrace(
    { tenant: API_TENANT, name: "intake", prompt: "intake-v1" },
    () => post(request),
  );
}

async function post(request: Request) {
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unconfigured") {
    console.error(
      "/api/intake: CHAT_API_SECRET is not set; refusing outside development.",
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
    model = modelFor("triage");
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    console.error(`/api/intake: ${error.message}`);
    return unavailable();
  }

  // Counted once it is about to be served, since triage spends model credit.
  const quota = await quotaOr503(() => takeChatRequest(ip));
  if (quota instanceof Response) return quota;
  if (!quota.allowed) return limited(quota.retryAfterSeconds);

  let filed: WorkRequest;
  try {
    filed = await intake(input.data.message, model);
  } catch (error) {
    // The model answered, but not with something a request can be made of: a triage
    // the request schema rejects, or a reply that doesn't fit TriageSchema at all.
    if (
      error instanceof InvalidTriageError ||
      NoObjectGeneratedError.isInstance(error)
    ) {
      console.error(`/api/intake: ${error.message}`);
      return Response.json(
        {
          error: "The message couldn't be turned into a valid request.",
          issues: (error instanceof InvalidTriageError
            ? error.issues
            : []) as ErrorResponse["issues"],
        } satisfies ErrorResponse,
        { status: 502, headers },
      );
    }
    console.error(`/api/intake: the message can't be triaged: ${error}`);
    return unavailable();
  }

  await track("request_submitted", {
    requestId: filed.id,
    team: filed.team,
    priority: filed.priority,
    channel: "api",
  });
  return Response.json({ request: toJson(filed) } satisfies PostResponse, {
    status: 201,
    headers,
  });
}

/** The hour's budget, or a 503 when it can't be read. */
async function quotaOr503(
  read: () => Promise<ChatQuota>,
): Promise<ChatQuota | Response> {
  try {
    return await read();
  } catch (error) {
    console.error(`/api/intake: the request limit can't be checked: ${error}`);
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

/** 503: intake can't run here right now; the detail is in the log. */
function unavailable() {
  return Response.json(
    {
      error: "Intake is not available right now.",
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
