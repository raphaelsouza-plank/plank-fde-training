// @ts-expect-error: Next.js ships no types for its compiled path-to-regexp.
import { pathToRegexp as compile } from "next/dist/compiled/path-to-regexp";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { POSTHOG_ASSETS_HOST, POSTHOG_INGEST_HOST } from "@/lib/posthog";
import {
  isVisitorId,
  newVisitorId,
  VISITOR_COOKIE,
  VISITOR_COOKIE_MAX_AGE,
} from "@/lib/visitor";

import { config, proxy } from "./proxy";

/** The path-to-regexp Next.js compiles each matcher's source with. */
const pathToRegexp: (source: string) => RegExp = compile;

/** Where the proxy sent a request: Next.js records a rewrite in this response header. */
function destination(path: string) {
  const response = proxy(new NextRequest(`http://localhost:3000${path}`));
  return response.headers.get("x-middleware-rewrite");
}

/** The Host header the proxy forwards, as Next.js records it on the response. */
function forwardedHost(path: string) {
  const response = proxy(
    new NextRequest(`http://localhost:3000${path}`, {
      headers: { host: "workbot.example", cookie: "ph=1" },
    }),
  );
  return response.headers.get("x-middleware-request-host");
}

describe("the PostHog proxy", () => {
  it("runs on /ingest", () => {
    expect(config.matcher).toContain("/ingest/:path*");
  });

  it("forwards events to PostHog's US ingest host, without /ingest", () => {
    expect(destination("/ingest/e/?ip=1&ver=1.457.12")).toBe(
      `https://${POSTHOG_INGEST_HOST}/e/?ip=1&ver=1.457.12`,
    );
    expect(destination("/ingest/flags/?v=2")).toBe(
      `https://${POSTHOG_INGEST_HOST}/flags/?v=2`,
    );
  });

  it("forwards scripts under /ingest/static to PostHog's US assets host", () => {
    expect(destination("/ingest/static/array.js")).toBe(
      `https://${POSTHOG_ASSETS_HOST}/static/array.js`,
    );
  });

  it("sends PostHog's host name as Host, since PostHog routes by it", () => {
    expect(forwardedHost("/ingest/e/")).toBe(POSTHOG_INGEST_HOST);
    expect(forwardedHost("/ingest/static/array.js")).toBe(POSTHOG_ASSETS_HOST);
  });

  it("forwards the bare /ingest to the ingest host's root", () => {
    expect(destination("/ingest")).toBe(`https://${POSTHOG_INGEST_HOST}/`);
  });
});

describe("the visitor id", () => {
  const page = (url: string, cookie?: string) =>
    proxy(new NextRequest(url, { headers: cookie ? { cookie } : undefined }));

  it("gives a browser without one a lasting, random id in an httpOnly cookie", () => {
    const response = page("https://workbot.example/chat");
    const cookie = response.cookies.get(VISITOR_COOKIE);

    expect(isVisitorId(cookie?.value)).toBe(true);
    expect(cookie).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
      maxAge: VISITOR_COOKIE_MAX_AGE,
    });
    expect(VISITOR_COOKIE_MAX_AGE).toBe(365 * 24 * 60 * 60);
    // The page rendering for this same request sees the new id.
    expect(response.headers.get("x-middleware-request-cookie")).toContain(
      `${VISITOR_COOKIE}=${cookie?.value}`,
    );
  });

  it("gives each new browser its own id", () => {
    const first = page("https://workbot.example/").cookies.get(VISITOR_COOKIE);
    const second = page("https://workbot.example/").cookies.get(VISITOR_COOKIE);
    expect(first?.value).not.toBe(second?.value);
  });

  it("keeps the id a browser already has", () => {
    const id = newVisitorId();
    const response = page(
      "https://workbot.example/chat",
      `${VISITOR_COOKIE}=${id}`,
    );
    expect(response.cookies.get(VISITOR_COOKIE)).toBeUndefined();
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("replaces a cookie WorkBot didn't make", () => {
    const response = page(
      "https://workbot.example/",
      `${VISITOR_COOKIE}=anonymous`,
    );
    expect(isVisitorId(response.cookies.get(VISITOR_COOKIE)?.value)).toBe(true);
  });

  it("marks the cookie Secure only over https", () => {
    const cookie = page("http://localhost:3000/").cookies.get(VISITOR_COOKIE);
    expect(cookie?.secure).toBe(false);
  });

  it("skips API routes, Next.js's files, the share images and files with an extension", () => {
    const pages = config.matcher[1];
    if (typeof pages === "string") throw new Error("expected a matcher object");
    const matches = (path: string) =>
      new RegExp(`^${pages.source.replace("/(", "/(?:")}$`).test(path);
    expect(matches("/")).toBe(true);
    expect(matches("/requests/new")).toBe(true);
    for (const path of [
      "/api",
      "/api/chat",
      "/_next/static/chunk.js",
      "/icon.svg",
      "/opengraph-image",
      "/apple-icon",
      "/ingest",
    ]) {
      expect(matches(path)).toBe(false);
    }
    // Prefetches skip it before it runs.
    expect(pages.missing).toContainEqual({
      type: "header",
      key: "next-router-prefetch",
    });
  });

  it("gives a prefetch no id, so a new browser's prefetches don't each mint one", () => {
    for (const headers of <Record<string, string>[]>[
      { "next-router-prefetch": "1" } as Record<string, string>,
      { purpose: "prefetch" },
      { "sec-purpose": "prefetch;prerender" },
    ]) {
      const response = proxy(
        new NextRequest("https://workbot.example/requests", { headers }),
      );
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });

  it("runs on pages that only start like api or ingest", () => {
    const [, pages] = config.matcher;
    if (typeof pages === "string") throw new Error("expected a matcher object");
    const matches = pathToRegexp(pages.source);
    for (const path of ["/ingestion", "/apiary", "/api-docs"]) {
      expect(matches.test(path), path).toBe(true);
    }
    for (const path of ["/api", "/api/chat", "/ingest", "/ingest/e"]) {
      expect(matches.test(path), path).toBe(false);
    }
  });
});

describe("sign-in", () => {
  const visit = (path: string, headers?: Record<string, string>) =>
    proxy(new NextRequest(`http://localhost:3000${path}`, { headers }));

  it("sends a staff page without a session to /sign-in, naming the page", () => {
    for (const path of ["/requests", "/admin/users", "/dashboards", "/voice"]) {
      const response = visit(`${path}?status=open`);
      expect(response.status, path).toBe(307);
      const to = new URL(response.headers.get("location")!);
      expect(to.pathname).toBe("/sign-in");
      expect(to.searchParams.get("next")).toBe(`${path}?status=open`);
    }
  });

  it("passes a staff page through with a session cookie or a key", () => {
    for (const headers of <Record<string, string>[]>[
      { cookie: "workbot_session=wbs_x" },
      { authorization: "Bearer wbk_x" },
    ]) {
      const response = visit("/requests", headers);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
    }
  });

  it("passes public pages through without a session", () => {
    for (const path of ["/", "/chat", "/policies", "/sign-in"]) {
      const response = visit(path);
      expect(response.headers.get("location"), path).toBeNull();
    }
  });
});
