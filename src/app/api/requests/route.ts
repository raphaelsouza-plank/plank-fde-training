import { connection } from "next/server";

import { invalid, NO_STORE as headers, refuseCall } from "@/lib/api-lock";
import { readBody } from "@/lib/http";
import { type WorkRequest } from "@/lib/request-model";
import { createRequest, listRequests } from "@/lib/requests";

import {
  GetRequestSchema,
  MAX_BODY_BYTES,
  PostRequestSchema,
  type ApiWorkRequest,
  type GetResponse,
  type PostResponse,
} from "./types";

/**
 * List requests: GET /api/requests
 *
 * Responds 200 with `{ requests }`, every stored request, newest first. Takes no query
 * parameters. Runs per request, since the list changes at runtime. Locked like POST.
 */
export async function GET(request: Request) {
  await connection();

  const refused = await refuseCall(
    request,
    "/api/requests",
    "The requests API",
  );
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
  const refused = await refuseCall(
    request,
    "/api/requests",
    "The requests API",
  );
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

/** Dates are not JSON: send createdAt as an ISO 8601 string. */
function toJson(request: WorkRequest): ApiWorkRequest {
  return { ...request, createdAt: request.createdAt.toISOString() };
}
