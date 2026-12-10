import { connection } from "next/server";

import { checkChatAccess } from "@/lib/chat-access";
import { type WorkRequest } from "@/lib/request-model";
import { createRequest, listRequests } from "@/lib/requests";

import {
  GetRequestSchema,
  PostRequestSchema,
  type ApiWorkRequest,
  type ErrorResponse,
  type GetResponse,
  type PostResponse,
} from "./types";

const headers = { "Cache-Control": "no-store" };

/**
 * List requests: GET /api/requests
 *
 * Responds 200 with `{ requests }`, every stored request, newest first. Takes no query
 * parameters. Runs per request, since the list changes at runtime.
 */
export async function GET(request: Request) {
  await connection();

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
 * 400 with the validation issues when the body is invalid or not JSON.
 *
 * Only for callers with the access key, `Authorization: Bearer <CHAT_API_SECRET>` (401
 * otherwise; with no secret set, open on a local dev server and 503 elsewhere): request
 * titles reach the generated views' instructions, so strangers mustn't write them. The
 * intake form files through its Server Action, not this route.
 */
export async function POST(request: Request) {
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unauthorized") {
    return Response.json(
      {
        error: "Send WorkBot's access key as Authorization: Bearer <key>.",
        issues: [],
      } satisfies ErrorResponse,
      {
        status: 401,
        headers: { ...headers, "WWW-Authenticate": 'Bearer realm="chat"' },
      },
    );
  }
  if (access === "unconfigured") {
    console.error(
      "/api/requests: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return Response.json(
      {
        error: "Filing through the API is not available right now.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 503, headers },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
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
