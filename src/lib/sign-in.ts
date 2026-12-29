/**
 * The parts of signing in that load anywhere, the proxy and client components
 * included: the roles, the session cookie, the pages that need a session, and where to
 * go after signing in. It reads nothing and imports nothing; the checks themselves are
 * in src/lib/auth.ts.
 */

/** The roles, lowest first: a check for one admits it and every role after it. */
export const ROLES = ["viewer", "employee", "agent", "admin"] as const;
export type Role = (typeof ROLES)[number];

/** Who may use something: anyone (`public`), or a role and every role above it. */
export type Access = "public" | Role;

/** Whether `role` (null: someone not signed in) reaches `access`. */
export function reaches(role: Role | null, access: Access): boolean {
  return (
    access === "public" ||
    (role !== null && ROLES.indexOf(role) >= ROLES.indexOf(access))
  );
}

/** The cookie that carries a session token. */
export const SESSION_COOKIE = "workbot_session";

/** How long a session lasts: 7 days, in seconds. */
export const SESSION_SECONDS = 7 * 24 * 60 * 60;

/** The staff pages: a request for one without a session or a key goes to /sign-in. */
export function isSignedInPage(pathname: string): boolean {
  return /^\/(?:requests|dashboards|voice|admin)(?:\/|$)/.test(pathname);
}

/**
 * Where to go after signing in: `next` when it is a path on this site, else the home
 * page. It is resolved as a URL against a placeholder origin, so `//x`, `/\x`,
 * `https://x` and anything else that leaves the site all fall back to "/". The resolved
 * path is checked too: resolving folds dot segments, so `/.//x` becomes `//x`, which a
 * browser reads as another site.
 */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/")) return "/";
  const base = "http://workbot.invalid";
  try {
    const url = new URL(next, base);
    return url.origin === base && !url.pathname.startsWith("//")
      ? `${url.pathname}${url.search}${url.hash}`
      : "/";
  } catch {
    return "/";
  }
}
