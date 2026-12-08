import { NextResponse, type NextRequest } from "next/server";

/**
 * A reverse proxy for PostHog: the browser sends analytics to `/ingest/*` on WorkBot's
 * own domain, and this forwards it to PostHog's US servers. Requests to our own domain
 * are not blocked by ad blockers the way requests to a tracking domain are, so the
 * intake funnel sees every visitor. posthog-js is pointed at `/ingest` as its api_host.
 */

/** Where PostHog receives events and answers flag and config requests. */
export const POSTHOG_INGEST_HOST = "us.i.posthog.com";

/** Where PostHog serves its scripts (the paths under `/ingest/static/`). */
export const POSTHOG_ASSETS_HOST = "us-assets.i.posthog.com";

export function proxy(request: NextRequest) {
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

// Only PostHog's traffic passes through the proxy; every page and API route skips it.
export const config = {
  matcher: "/ingest/:path*",
};
