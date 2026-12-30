import { connection } from "next/server";

import { authorized } from "@/lib/auth";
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
 * parameters. Runs per request, since the list changes at runtime. Needs a viewer or
 * above: 401 without a key or session, 403 below the role.
 */
export async function GET(request: Request) {
  const caller = await authorized(request, "viewer");
  if (caller instanceof Response) return caller;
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
 * Needs an employee or above (401, 403 as GET). It calls no model, so it takes no turn
 * of the hourly budget. The intake form files through its Server Action, not this route.
 */
export async function POST(request: Request) {
  const caller = await authorized(request, "employee");
  if (caller instanceof Response) return caller;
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
