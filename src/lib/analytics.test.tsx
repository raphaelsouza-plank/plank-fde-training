import { isValidElement, Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CAPTURE_URL,
  PAGE_VIEW,
  track,
  Track,
  TrackPageView,
} from "./analytics";

// after() only runs inside a Next.js request: collect its callbacks to run them by hand,
// which also shows that nothing is sent until the response is done.
const pending = vi.hoisted(() => ({
  callbacks: [] as (() => Promise<void>)[],
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn((callback: () => Promise<void>) =>
    pending.callbacks.push(callback),
  ),
  connection: vi.fn(async () => {}),
}));

// The visitor's request headers and visitor cookie, set per test.
const request = vi.hoisted(() => ({
  headers: new Headers(),
  visitor: undefined as string | undefined,
}));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({
    get: (name: string) =>
      name === "workbot_visitor" && request.visitor !== undefined
        ? { name, value: request.visitor }
        : undefined,
  }),
}));

const fetchMock = vi.fn();

beforeEach(() => {
  pending.callbacks = [];
  request.visitor = undefined;
  request.headers = new Headers({
    "x-forwarded-for": "203.0.113.7, 10.0.0.1",
    "user-agent": "Mozilla/5.0 Test",
  });
  fetchMock.mockReset().mockResolvedValue(new Response(null, { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("POSTHOG_KEY", "phc_test123");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Runs what after() was given, as Next.js would once the response is sent. */
async function finishResponse() {
  for (const callback of pending.callbacks) await callback();
}

/** The JSON bodies posted to PostHog. */
function posted() {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body));
}

describe("track", () => {
  it("posts the event to PostHog's capture endpoint, but only after the response", async () => {
    await track("request_submitted", { team: "design", priority: "high" });

    expect(fetchMock).not.toHaveBeenCalled();
    await finishResponse();

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(CAPTURE_URL);
    expect(CAPTURE_URL).toBe("https://us.i.posthog.com/i/v0/e/");
    expect(init).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    expect(posted()[0]).toMatchObject({
      api_key: "phc_test123",
      event: "request_submitted",
      distinct_id: expect.stringMatching(/^[0-9a-f]{32}$/),
      timestamp: expect.any(String),
      properties: { team: "design", priority: "high", $lib: "workbot-server" },
    });
  });

  it("does nothing without a POSTHOG_KEY", async () => {
    vi.stubEnv("POSTHOG_KEY", undefined);

    await track("request_submitted");
    await finishResponse();

    expect(pending.callbacks).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives one visitor the same id across events, so a funnel lines them up", async () => {
    await track(PAGE_VIEW);
    await track("request_submitted");
    await finishResponse();

    const [view, submit] = posted();
    expect(view.distinct_id).toBe(submit.distinct_id);
  });

  it("gives another browser another id", async () => {
    await track(PAGE_VIEW);
    request.headers = new Headers({
      "x-forwarded-for": "203.0.113.7",
      "user-agent": "Another Browser",
    });
    await track(PAGE_VIEW);
    await finishResponse();

    const [first, second] = posted();
    expect(first.distinct_id).not.toBe(second.distinct_id);
  });

  it("sends events under the browser's visitor id when it has one, the same on any day", async () => {
    request.visitor = "0b6b4b8e-3c1f-4d2a-9e5f-7a8b9c0d1e2f";
    await track("request_submitted");
    vi.setSystemTime(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000));
    await track("request_submitted");
    vi.useRealTimers();
    await finishResponse();

    expect(posted().map((body) => body.distinct_id)).toEqual([
      request.visitor,
      request.visitor,
    ]);
  });

  it("falls back to today's anonymous id without a visitor id, such as an API call", async () => {
    await track("request_submitted");
    await finishResponse();

    const [body] = posted();
    expect(body.distinct_id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("never sends the visitor's IP address", async () => {
    await track(PAGE_VIEW);
    await finishResponse();

    expect(fetchMock.mock.calls[0]![1].body).not.toContain("203.0.113.7");
  });

  it("logs a failed post instead of throwing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValue(new Error("network down"));

    await track("request_submitted");
    await expect(finishResponse()).resolves.toBeUndefined();

    expect(log).toHaveBeenCalledWith(
      'Analytics: could not send "request_submitted".',
      expect.any(Error),
    );
  });

  it("logs when PostHog rejects the event", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));

    await track("request_submitted");
    await finishResponse();

    expect(log).toHaveBeenCalledWith(
      'Analytics: PostHog answered 401 to "request_submitted".',
    );
  });
});

describe("Track", () => {
  it("renders the page view inside a Suspense boundary", () => {
    const element = Track({ path: "/requests/new" });

    expect(isValidElement(element)).toBe(true);
    expect(element.type).toBe(Suspense);
    expect(element.props).toMatchObject({ fallback: null });
    const child = (element.props as { children: React.ReactElement }).children;
    expect(child.type).toBe(TrackPageView);
    expect(child.props).toEqual({ path: "/requests/new" });
  });

  it("posts a $pageview event with the page's URL and path, and renders nothing", async () => {
    expect(
      await TrackPageView({
        path: "/requests/new",
        properties: { form: "intake" },
      }),
    ).toBeNull();
    await finishResponse();

    expect(posted()).toEqual([
      expect.objectContaining({
        event: "$pageview",
        properties: {
          $current_url: "http://localhost:3000/requests/new",
          $pathname: "/requests/new",
          form: "intake",
          $lib: "workbot-server",
        },
      }),
    ]);
  });
});
