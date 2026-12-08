/**
 * PostHog's US hosts. `src/proxy.ts` forwards the browser's `/ingest` requests to them,
 * and `src/lib/analytics.tsx` sends server-side events to the ingest host. No server-only
 * code, so the proxy can import it.
 */

/** Where PostHog receives events and answers flag and config requests. */
export const POSTHOG_INGEST_HOST = "us.i.posthog.com";

/** Where PostHog serves its scripts (the paths under `/ingest/static/`). */
export const POSTHOG_ASSETS_HOST = "us-assets.i.posthog.com";
