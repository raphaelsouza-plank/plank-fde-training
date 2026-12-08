import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  postHogServer,
  posthogApi,
  posthogServer,
  withoutPosthogProperties,
} from "./posthog";

// A fake fetch stands in for PostHog: it records every request the server builds and
// answers with canned responses, so the tests check URLs, headers, bodies and shapes.

type Call = { url: string; method: string; headers: Headers; body: unknown };

let calls: Call[];
let answer: (call: Call) => Response;

const fakeFetch: typeof fetch = async (input, init = {}) => {
  const call: Call = {
    url: String(input),
    method: init.method ?? "GET",
    headers: new Headers(init.headers),
    body: init.body ? JSON.parse(String(init.body)) : undefined,
  };
  calls.push(call);
  return answer(call);
};

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const EVENT_ROWS = {
  columns: ["event", "distinct_id", "timestamp", "properties"],
  results: [
    [
      "request_submitted",
      "visitor-1",
      "2026-12-08T14:17:57.000Z",
      JSON.stringify({
        requestId: "e9220ec0",
        team: "design",
        priority: "high",
        $lib: "workbot-server",
        $current_url: "http://localhost:3000/requests/new",
        $geoip_city_name: "Lisbon",
      }),
    ],
    [
      "$pageview",
      "visitor-1",
      "2026-12-08T14:17:55.000Z",
      JSON.stringify({ $pathname: "/requests/new", $lib: "workbot-server" }),
    ],
  ],
};

let client: Client;

beforeEach(async () => {
  calls = [];
  answer = () => json(EVENT_ROWS);
  vi.useFakeTimers({
    now: new Date("2026-12-08T15:00:00.000Z"),
    toFake: ["Date"],
  });

  const api = posthogApi({
    projectId: "12345",
    apiKey: "phx_test",
    fetch: fakeFetch,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await posthogServer(api).connect(serverTransport);
  client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
});

afterEach(async () => {
  await client.close();
  vi.useRealTimers();
});

type ToolResult = { content: { text: string }[]; isError?: boolean };

async function callTool(name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

/** The HogQL request body the server sent. */
function hogql(call: Call) {
  return (
    call.body as { query: { kind: string; query: string; values: object } }
  ).query;
}

describe("the PostHog MCP server", () => {
  it("is exported as posthogServer and as postHogServer, the name WB-20 uses", () => {
    expect(postHogServer).toBe(posthogServer);
  });

  it("offers get-events, get-event-definitions and check-event-fired, all read-only", async () => {
    const { tools } = await client.listTools();

    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "check-event-fired",
      "get-event-definitions",
      "get-events",
    ]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint)).toBe(true);
  });
});

describe("get-events", () => {
  it("POSTs a HogQL query to the project's query endpoint with the personal API key", async () => {
    await callTool("get-events", { event: "request_submitted" });

    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call!.url).toBe("https://us.posthog.com/api/projects/12345/query/");
    expect(call!.method).toBe("POST");
    expect(call!.headers.get("Authorization")).toBe("Bearer phx_test");
    expect(call!.headers.get("Content-Type")).toBe("application/json");
    expect(hogql(call!).kind).toBe("HogQLQuery");
  });

  it("filters by name, visitor and time window, with values passed apart from the query", async () => {
    await callTool("get-events", {
      event: "request_submitted",
      distinctId: "visitor-1",
      after: "2026-12-08T14:00:00Z",
      before: "2026-12-08T15:00:00Z",
      limit: 5,
    });

    const { query, values } = hogql(calls[0]!);
    expect(query).toBe(
      "SELECT event, distinct_id, timestamp, properties FROM events WHERE event = {event} AND distinct_id = {distinctId} AND timestamp >= toDateTime({since}) AND timestamp < toDateTime({before}) ORDER BY timestamp DESC LIMIT {limit}",
    );
    expect(values).toEqual({
      event: "request_submitted",
      distinctId: "visitor-1",
      since: "2026-12-08T14:00:00Z",
      before: "2026-12-08T15:00:00Z",
      limit: 5,
    });
  });

  it("turns `minutes` into a window ending now", async () => {
    await callTool("get-events", { minutes: 30 });

    const { query, values } = hogql(calls[0]!);
    expect(query).toContain("WHERE timestamp >= toDateTime({since})");
    expect(values).toMatchObject({
      since: "2026-12-08T14:30:00.000Z",
      limit: 20,
    });
  });

  it("never puts a value into the HogQL text", async () => {
    const sneaky = "x' OR 1=1 --";
    await callTool("get-events", { event: sneaky, distinctId: sneaky });

    expect(hogql(calls[0]!).query).not.toContain(sneaky);
  });

  it("returns the events, newest first, without PostHog's $ properties", async () => {
    const result = await callTool("get-events", {});

    expect(JSON.parse(result.content[0]!.text)).toEqual({
      count: 2,
      events: [
        {
          event: "request_submitted",
          distinctId: "visitor-1",
          timestamp: "2026-12-08T14:17:57.000Z",
          properties: {
            requestId: "e9220ec0",
            team: "design",
            priority: "high",
          },
        },
        {
          event: "$pageview",
          distinctId: "visitor-1",
          timestamp: "2026-12-08T14:17:55.000Z",
          properties: {},
        },
      ],
    });
  });

  it("reports PostHog's errors instead of throwing", async () => {
    answer = () => json({ detail: "Invalid personal API key." }, 401);

    const result = await callTool("get-events", {});

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(
      'Could not get events: PostHog answered 401: {"detail":"Invalid personal API key."}',
    );
  });
});

describe("get-event-definitions", () => {
  beforeEach(() => {
    answer = () =>
      json({
        count: 2,
        next: null,
        results: [
          {
            id: "a",
            name: "request_submitted",
            last_seen_at: "2026-12-08T14:17:57Z",
          },
          { id: "b", name: "$pageview", last_seen_at: null },
        ],
      });
  });

  it("GETs the project's event definitions, with the search and limit", async () => {
    await callTool("get-event-definitions", { search: "request", limit: 50 });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(
      "https://us.posthog.com/api/projects/12345/event_definitions/?limit=50&search=request",
    );
    expect(calls[0]!.headers.get("Authorization")).toBe("Bearer phx_test");
  });

  it("returns each name with when it was last seen", async () => {
    const result = await callTool("get-event-definitions", {});

    expect(calls[0]!.url).toBe(
      "https://us.posthog.com/api/projects/12345/event_definitions/?limit=100",
    );
    expect(JSON.parse(result.content[0]!.text)).toEqual({
      count: 2,
      events: [
        { name: "request_submitted", lastSeenAt: "2026-12-08T14:17:57Z" },
        { name: "$pageview", lastSeenAt: null },
      ],
    });
  });
});

describe("check-event-fired", () => {
  it("counts the event in the last N minutes", async () => {
    answer = () =>
      json({
        columns: ["fired", "last"],
        results: [[3, "2026-12-08T14:17:57Z"]],
      });

    await callTool("check-event-fired", {
      event: "request_submitted",
      minutes: 120,
    });

    const { query, values } = hogql(calls[0]!);
    expect(calls[0]!.url).toBe(
      "https://us.posthog.com/api/projects/12345/query/",
    );
    expect(query).toBe(
      "SELECT count() AS fired, max(timestamp) AS last FROM events WHERE event = {event} AND timestamp >= toDateTime({since})",
    );
    expect(values).toEqual({
      event: "request_submitted",
      since: "2026-12-08T13:00:00.000Z",
    });
  });

  it("answers yes in one sentence, with how often and when last", async () => {
    answer = () =>
      json({
        columns: ["fired", "last"],
        results: [[3, "2026-12-08T14:17:57Z"]],
      });

    const result = await callTool("check-event-fired", {
      event: "request_submitted",
    });

    expect(result.content[0]!.text).toBe(
      'Yes: "request_submitted" was captured 3 times in the last 60 minutes, most recently at 2026-12-08T14:17:57Z.',
    );
  });

  it("answers no in one sentence when it did not fire", async () => {
    answer = () => json({ columns: ["fired", "last"], results: [[0, null]] });

    const result = await callTool("check-event-fired", {
      event: "request_viewed",
      minutes: 1,
    });

    expect(result.content[0]!.text).toBe(
      'No: "request_viewed" was not captured in the last 1 minute.',
    );
  });
});

describe("withoutPosthogProperties", () => {
  it("keeps WorkBot's properties and drops every $ one", () => {
    expect(
      withoutPosthogProperties({
        team: "design",
        $lib: "x",
        $set: { a: 1 },
        status: "open",
      }),
    ).toEqual({ team: "design", status: "open" });
  });
});
