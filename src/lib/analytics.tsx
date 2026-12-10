import "server-only";

import { createHash } from "node:crypto";

import { headers } from "next/headers";
import { after, connection } from "next/server";
import { Suspense } from "react";

import { config } from "@/lib/config";
import { siteUrl } from "@/lib/metadata";
import { POSTHOG_INGEST_HOST } from "@/lib/posthog";
import { visitorId } from "@/lib/visitor";

/**
 * Server-side analytics for the intake funnel, sent to PostHog.
 *
 * `track` records an event; the `Track` component records a page view. Both send from
 * inside `after()`, once the response has gone, so analytics never slows a page or a
 * form. Without a POSTHOG_KEY nothing is sent, which keeps development and tests quiet.
 */

/** PostHog's endpoint for capturing one event. */
export const CAPTURE_URL = `https://${POSTHOG_INGEST_HOST}/i/v0/e/`;

/** PostHog's name for a page view, which its web analytics and funnels recognize. */
export const PAGE_VIEW = "$pageview";

/** Event properties: plain values, so they survive JSON. */
export type Properties = Record<string, string | number | boolean | null>;

/**
 * The id a request's events go under: the browser's visitor id (its cookie, see
 * `@/lib/visitor`), so its visits line up across days; without one, such as an API call,
 * today's hash of the IP address and browser, so the funnel still counts it.
 */
async function distinctIdFor(key: string): Promise<string> {
  return (await visitorId()) ?? (await dailyVisitorHash(key));
}

/**
 * Who the visitor is, without a cookie: a hash of their IP address and browser, salted
 * with the day. A page view and the submit that follows share it, so they line up in a
 * funnel, but it changes daily and the raw IP is never sent to PostHog.
 */
async function dailyVisitorHash(key: string): Promise<string> {
  const request = await headers();
  const ip =
    request.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    request.get("x-real-ip") ??
    "";
  const userAgent = request.get("user-agent") ?? "";
  const day = new Date().toISOString().slice(0, 10);

  return createHash("sha256")
    .update([key, day, ip, userAgent].join("\n"))
    .digest("hex")
    .slice(0, 32);
}

/**
 * Records `event` with `properties` in PostHog. Reads the request now and posts in
 * `after()`, so it adds no time to the response; never throws (a failed post is logged
 * on the server). Does nothing without a POSTHOG_KEY.
 */
export async function track(
  event: string,
  properties: Properties = {},
): Promise<void> {
  const key = config.posthogKey;
  if (!key) return;

  // Request data must be read here: Server Components cannot read it inside after().
  const distinctId = await distinctIdFor(key);
  const timestamp = new Date().toISOString();

  after(async () => {
    try {
      const response = await fetch(CAPTURE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: key,
          event,
          distinct_id: distinctId,
          timestamp,
          properties: { ...properties, $lib: "workbot-server" },
        }),
      });
      if (!response.ok) {
        console.error(
          `Analytics: PostHog answered ${response.status} to "${event}".`,
        );
      }
    } catch (error) {
      console.error(`Analytics: could not send "${event}".`, error);
    }
  });
}

/** Records a page view of `path` (e.g. "/requests/new"), with any extra properties. */
export async function TrackPageView({
  path,
  properties = {},
}: {
  path: string;
  properties?: Properties;
}) {
  // A page view happens per request, never at build time.
  await connection();
  await track(PAGE_VIEW, {
    $current_url: new URL(path, siteUrl()).href,
    $pathname: path,
    ...properties,
  });
  return null;
}

/**
 * Put `<Track path="/requests/new" />` on a page to record a page view of it. It renders
 * nothing; the view is recorded inside a Suspense boundary, so the rest of the page
 * stays static and never waits for it.
 */
export function Track(props: { path: string; properties?: Properties }) {
  return (
    <Suspense fallback={null}>
      <TrackPageView {...props} />
    </Suspense>
  );
}
