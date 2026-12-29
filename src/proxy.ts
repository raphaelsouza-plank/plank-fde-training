import { NextResponse, type NextRequest } from "next/server";

import { POSTHOG_ASSETS_HOST, POSTHOG_INGEST_HOST } from "@/lib/posthog";
import { isSignedInPage, SESSION_COOKIE } from "@/lib/sign-in";
import {
  isVisitorId,
  newVisitorId,
  VISITOR_COOKIE,
  VISITOR_COOKIE_MAX_AGE,
} from "@/lib/visitor";

/**
 * Three jobs, before a request reaches the app:
 *
 * - A reverse proxy for PostHog: the browser sends analytics to `/ingest/*` on WorkBot's
 *   own domain, and this forwards it to PostHog's US servers. Requests to our own domain
 *   are not blocked by ad blockers the way requests to a tracking domain are, so the
 *   intake funnel sees every visitor. posthog-js is pointed at `/ingest` as its api_host.
 * - The visitor id: a page request from a browser without a valid id gets a new one, in
 *   an httpOnly cookie that lasts a year. The page rendering for that same request
 *   already sees it. API routes are skipped, so an API caller is never given an id.
 * - Sign-in: a staff page (`isSignedInPage`) asked for without a session cookie or a
 *   key goes to `/sign-in?next=<the page>`. This only looks for one: the page checks it
 *   on the server (`requireUser`, src/lib/auth.ts), which is the boundary.
 */
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (pathname === "/ingest" || pathname.startsWith("/ingest/")) {
    return toPostHog(request);
  }
  // A prefetch isn't a visit: the page the browser opens sets the id, so a new browser's
  // prefetches don't each mint one.
  if (isPrefetch(request)) return NextResponse.next();
  if (isSignedInPage(pathname) && !hasCredentials(request)) {
    const url = new URL("/sign-in", request.url);
    url.searchParams.set("next", `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(url);
  }
  return withVisitorId(request);
}

function hasCredentials(request: NextRequest): boolean {
  return (
    request.cookies.has(SESSION_COOKIE) || request.headers.has("authorization")
  );
}

/** Next.js's own link prefetches, and browsers' speculative ones. */
function isPrefetch(request: NextRequest): boolean {
  return (
    request.headers.has("next-router-prefetch") ||
    request.headers.get("purpose") === "prefetch" ||
    request.headers.get("sec-purpose")?.includes("prefetch") === true
  );
}

function toPostHog(request: NextRequest) {
  const url = request.nextUrl.clone();
  const host = url.pathname.startsWith("/ingest/static/")
    ? POSTHOG_ASSETS_HOST
    : POSTHOG_INGEST_HOST;

  url.protocol = "https";
  url.hostname = host;
  url.port = "443";
  url.pathname = url.pathname.replace(/^\/ingest/, "") || "/";

  // PostHog routes by Host, so it must name PostHog, not WorkBot.
  const headers = new Headers(request.headers);
  headers.set("host", host);

  return NextResponse.rewrite(url, { request: { headers } });
}

function withVisitorId(request: NextRequest) {
  if (isVisitorId(request.cookies.get(VISITOR_COOKIE)?.value)) {
    return NextResponse.next();
  }

  const id = newVisitorId();
  // The page rendering for this request reads the new id from its cookies.
  request.cookies.set(VISITOR_COOKIE, id);
  const response = NextResponse.next({
    request: { headers: new Headers(request.headers) },
  });
  response.cookies.set(VISITOR_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: VISITOR_COOKIE_MAX_AGE,
  });
  return response;
}

// PostHog's traffic, and pages. API routes, Next.js's own files, the share and Apple
// icon images, files with an extension (robots.txt, icon.svg) and prefetches skip it.
export const config = {
  matcher: [
    "/ingest/:path*",
    {
      source:
        "/((?!api(?:/|$)|_next/|ingest(?:/|$)|opengraph-image|apple-icon|.*\\..*).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
