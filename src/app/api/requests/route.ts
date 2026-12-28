import { connection } from "next/server";

import {
  CHAT_REQUESTS_PER_HOUR,
  checkChatAccess,
  clientIp,
  peekChatRequest,
  takeChatRequest,
} from "@/lib/chat-access";
import { readBody } from "@/lib/http";
import { type WorkRequest } from "@/lib/request-model";
import { createRequest, listRequests } from "@/lib/requests";

import {
  GetRequestSchema,
  MAX_BODY_BYTES,
  PostRequestSchema,
  type ApiWorkRequest,
  type ErrorResponse,
  type GetResponse,
  type PostResponse,
} from "./types";
import { customer } from "@/lib/customer";

const headers = { "Cache-Control": "no-store" };

/**
 * List requests: GET /api/requests
 *
 * Responds 200 with `{ requests }`, every stored request, newest first. Takes no query
 * parameters. Runs per request, since the list changes at runtime. Locked like POST.
 */
export async function GET(request: Request) {
  await connection();

  const refused = await refuse(request);
  if (refused) return refused;

  const query = GetRequestSchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) return invalid(query.error.issues);

  return Response.json(
    { requests: (await listRequests()).map(toJson) } satisfies GetResponse,
    { headers },
  );
}

/**
 * Create a request: POST /api/requests
 *
 * Takes a JSON body of `{ title, details?, team, priority? }`, validated by the same
 * schema as the intake form. Responds 201 with `{ request }`, the stored request, or
 * 400 with the validation issues when the body is invalid or not JSON, or with a
 * `too_big` issue when it is over `MAX_BODY_BYTES` (refused before it is buffered).
 *
 * Only for callers with the access key, `Authorization: Bearer <CHAT_API_SECRET>` (401
 * otherwise; with no secret set, open on a local dev server and 503 elsewhere): request
 * titles reach the generated views' instructions, so strangers mustn't write them. Each
 * wrong key counts against the IP's hourly budget (429 once it is used up). The intake
 * form files through its Server Action, not this route.
 */
export async function POST(request: Request) {
  const refused = await refuse(request);
  if (refused) return refused;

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

  return Response.json(
    { request: toJson(await createRequest(input.data)) } satisfies PostResponse,
    { status: 201, headers },
  );
}

/**
 * The lock on both methods, or null to go on. A client IP that used up its hour's budget
 * (shared with the chat and views) gets a 429 before its key is checked, and each wrong
 * key counts against that budget, so keys can't be guessed without limit. Calls with the
 * right key are not counted. Without a secret: open on a local dev server, 503 elsewhere.
 */
async function refuse(request: Request): Promise<Response | null> {
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unconfigured") {
    console.error(
      "/api/requests: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return unavailable();
  }

  const ip = clientIp(request.headers);
  try {
    const peek = await peekChatRequest(ip);
    if (!peek.allowed) return limited(peek.retryAfterSeconds);
    if (access === "allowed") return null;
    await takeChatRequest(ip);
  } catch (error) {
    console.error(
      `/api/requests: the request limit can't be checked: ${error}`,
    );
    return unavailable();
  }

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

/** 503: the API can't be used here; the detail is in the log. */
function unavailable() {
  return Response.json(
    {
      error: "The requests API is not available right now.",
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
