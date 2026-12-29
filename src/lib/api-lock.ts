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

/** What `gateKey` found, for its caller to answer in its own form. */
export type KeyGate =
  | { outcome: "allowed" }
  | { outcome: "wrong" }
  | { outcome: "tooMany"; retryAfterSeconds: number }
  | { outcome: "unconfigured" }
  | { outcome: "unavailable" };

/**
 * The chat's access key and the hour's budget, checked as every keyed caller does: an
 * API route (`refuseCall`) and a generated page's Server Action (`addRecord`). A client
 * IP that used up its hour (shared with the chat and views) is refused before its key is
 * tried, right or wrong, so keys can't be guessed without limit; a wrong key takes a turn
 * (one statement: it is refused once the hour is used); the right key takes none. When
 * the budget can't be checked, or no secret is set outside a local dev server, the
 * caller refuses. `caller` names it in the log.
 */
export async function gateKey(
  authorization: string | null,
  ip: string,
  caller: string,
): Promise<KeyGate> {
  const access = checkChatAccess(authorization);
  if (access === "unconfigured") {
    console.error(
      `${caller}: CHAT_API_SECRET is not set; refusing outside development.`,
    );
    return { outcome: "unconfigured" };
  }
  try {
    const quota =
      access === "allowed"
        ? await peekChatRequest(ip)
        : await takeChatRequest(ip);
    if (!quota.allowed) {
      return { outcome: "tooMany", retryAfterSeconds: quota.retryAfterSeconds };
    }
    return { outcome: access === "allowed" ? "allowed" : "wrong" };
  } catch (error) {
    console.error(`${caller}: the request limit can't be checked: ${error}`);
    return { outcome: "unavailable" };
  }
}

/**
 * The lock on an API route that needs the chat's access key, `Authorization: Bearer
 * <CHAT_API_SECRET>`, or null to go on (`gateKey`): 429 once the IP used up its hour,
 * 401 for a missing or wrong key, and 503 without a secret outside development or when
 * the budget can't be checked. `route` names the route in the log, `what` in the 503
 * ("The requests API").
 */
export async function refuseCall(
  request: Request,
  route: string,
  what: string,
): Promise<Response | null> {
  const gate = await gateKey(
    request.headers.get("Authorization"),
    clientIp(request.headers),
    route,
  );
  switch (gate.outcome) {
    case "allowed":
      return null;
    case "tooMany":
      return apiError(
        429,
        `Too many tries: at most ${CHAT_REQUESTS_PER_HOUR} an hour, shared with the chat and views. Try again later.`,
        [],
        { "Retry-After": String(gate.retryAfterSeconds) },
      );
    case "wrong":
      return apiError(
        401,
        `Send ${customer.assistant}'s access key as Authorization: Bearer <key>.`,
        [],
        { "WWW-Authenticate": 'Bearer realm="chat"' },
      );
    case "unconfigured":
    case "unavailable":
      return apiError(503, `${what} is not available right now.`);
  }
}
