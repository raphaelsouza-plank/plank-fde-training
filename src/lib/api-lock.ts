import "server-only";

import { readBody } from "./http.ts";

/** Every API response, errors included, is sent with this. */
export const NO_STORE = { "Cache-Control": "no-store" };

/** An API error's body, as each route's `ErrorResponseSchema` gives it. */
type Issue = { code: string; message: string; path: PropertyKey[] };

/** 400, never cached: the body or query `issues` say what is wrong. */
export function invalid(issues: readonly Issue[]): Response {
  return Response.json(
    { error: "Invalid request", issues },
    { status: 400, headers: NO_STORE },
  );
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
