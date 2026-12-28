import { cookies } from "next/headers";

/**
 * Who a browser is, across visits: a random id the proxy keeps in a cookie, set on the
 * browser's first page visit. API callers (a curl, a script) usually have no cookie,
 * and then have no id. There is no shared "anonymous" id: anything keyed by visitor
 * (such as memory, later) must treat no id as nothing to read and nothing to keep, so
 * strangers' data never mixes.
 */

/** The cookie that holds the visitor id. */
export const VISITOR_COOKIE = "workbot_visitor";

/** How long the cookie lasts: a year, in seconds. */
export const VISITOR_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

const ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Whether `value` is an id the proxy could have made: a random (v4) UUID. */
export function isVisitorId(value: string | undefined): value is string {
  return value !== undefined && ID_PATTERN.test(value);
}

/** A new visitor id. */
export function newVisitorId(): string {
  return crypto.randomUUID();
}

/**
 * This request's visitor id: the cookie's value, or undefined when the request has no
 * cookie (such as an API call) or one WorkBot didn't make.
 */
export async function visitorId(): Promise<string | undefined> {
  const value = (await cookies()).get(VISITOR_COOKIE)?.value;
  return isVisitorId(value) ? value : undefined;
}

/** Whom this request's model calls are traced for: its visitor, or `api` without one. */
export async function visitorTenant(): Promise<string> {
  // API_TENANT in src/lib/tracing.ts, written out: the proxy loads this module, and
  // tracing would bring the database with it.
  return (await visitorId()) ?? "api";
}
