import "server-only";

import { readBody } from "./http.ts";

/** Every API response, errors included, is sent with this. */
export const NO_STORE = { "Cache-Control": "no-store" };

/** An API error's body, as each route's `ErrorResponseSchema` gives it. */
type Issue = { code: string; message: string; path: PropertyKey[] };

/** An API error: `{ error, issues }` with `status`, never cached. */
export function apiError(
  status: number,
  error: string,
  issues: readonly Issue[] = [],
  extra: Record<string, string> = {},
): Response {
  return Response.json(
    { error, issues },
    { status, headers: { ...NO_STORE, ...extra } },
  );
}

/** 400: the body or query `issues` say what is wrong. */
export function invalid(issues: readonly Issue[]): Response {
  return apiError(400, "Invalid request", issues);
}

/**
 * A request's JSON body, or the 400 to answer: over `maxBytes` (refused before it is
 * buffered) or not JSON.
 */
export async function readJson(
  request: Request,
  maxBytes: number,
): Promise<{ body: unknown } | Response> {
  const text = await readBody(request, maxBytes);
  if (text === null) {
    return invalid([
      {
        code: "too_big",
        message: `The body can be at most ${maxBytes / 1_000} KB.`,
        path: [],
      },
    ]);
  }
  try {
    return { body: JSON.parse(text) };
  } catch {
    return invalid([
      { code: "invalid_json", message: "Body must be valid JSON.", path: [] },
    ]);
  }
}
