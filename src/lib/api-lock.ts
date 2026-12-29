import "server-only";

import {
  CHAT_REQUESTS_PER_HOUR,
  checkChatAccess,
  clientIp,
  peekChatRequest,
  takeChatRequest,
} from "./chat-access.ts";
import { customer } from "./customer.ts";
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

/**
 * The lock on an API route that needs the chat's access key, `Authorization: Bearer
 * <CHAT_API_SECRET>`, or null to go on. A client IP that used up its hour's budget
 * (shared with the chat and views) gets a 429 before its key is checked, and each wrong
 * key counts against that budget, so keys can't be guessed without limit (401). Calls
 * with the right key are not counted. Without a secret: open on a local dev server,
 * 503 elsewhere. `route` names the route in the log, `what` in the 503 ("The requests
 * API").
 */
export async function refuseCall(
  request: Request,
  route: string,
  what: string,
): Promise<Response | null> {
  const unavailable = () =>
    apiError(503, `${what} is not available right now.`);
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unconfigured") {
    console.error(
      `${route}: CHAT_API_SECRET is not set; refusing outside development.`,
    );
    return unavailable();
  }

  const ip = clientIp(request.headers);
  try {
    const peek = await peekChatRequest(ip);
    if (!peek.allowed) {
      return apiError(
        429,
        `Too many tries: at most ${CHAT_REQUESTS_PER_HOUR} an hour, shared with the chat and views. Try again later.`,
        [],
        { "Retry-After": String(peek.retryAfterSeconds) },
      );
    }
    if (access === "allowed") return null;
    await takeChatRequest(ip);
  } catch (error) {
    console.error(`${route}: the request limit can't be checked: ${error}`);
    return unavailable();
  }

  return apiError(
    401,
    `Send ${customer.assistant}'s access key as Authorization: Bearer <key>.`,
    [],
    { "WWW-Authenticate": 'Bearer realm="chat"' },
  );
}
