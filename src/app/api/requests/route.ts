import { connection } from "next/server";

import { invalid, NO_STORE, readJson } from "@/lib/api-lock";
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
 * parameters. Runs per request, since the list changes at runtime. Open until sign-in
 * exists, like POST.
 */
export async function GET(request: Request) {
  await connection();

  const query = GetRequestSchema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!query.success) return invalid(query.error.issues);

  return Response.json(
    { requests: (await listRequests()).map(toJson) } satisfies GetResponse,
    { headers: NO_STORE },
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
 * Open to any caller until sign-in exists: it calls no model, so it takes no turn of
 * the hourly budget. The intake form files through its Server Action, not this route.
 */
export async function POST(request: Request) {
  const read = await readJson(request, MAX_BODY_BYTES);
  if (read instanceof Response) return read;

  const input = PostRequestSchema.safeParse(read.body);
  if (!input.success) return invalid(input.error.issues);

  return Response.json(
    { request: toJson(await createRequest(input.data)) } satisfies PostResponse,
    { status: 201, headers: NO_STORE },
  );
}

/** Dates are not JSON: send createdAt as an ISO 8601 string. */
function toJson(request: WorkRequest): ApiWorkRequest {
  return { ...request, createdAt: request.createdAt.toISOString() };
}
