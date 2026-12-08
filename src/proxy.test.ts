import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { POSTHOG_ASSETS_HOST, POSTHOG_INGEST_HOST } from "@/lib/posthog";

import { config, proxy } from "./proxy";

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
  it("only runs on /ingest", () => {
    expect(config.matcher).toBe("/ingest/:path*");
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
