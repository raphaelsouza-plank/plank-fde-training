import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/**
 * An MCP server over WorkBot's PostHog project, for agents to check analytics: recent
 * events, the event names PostHog knows, and whether an event fired lately.
 *
 * `posthogServer(api)` takes the API client instead of building one, so tests can give
 * it a fake `fetch` through `posthogApi`. Everything it returns drops PostHog's own
 * `$`-prefixed properties, leaving the properties WorkBot sent (requestId, team, …).
 */

/** PostHog's US host for its private API (events go in through us.i.posthog.com). */
export const POSTHOG_API_HOST = "https://us.posthog.com";

/** The most events get-events returns. */
export const MAX_EVENTS = 100;

/** A HogQL query's answer: column names, and one array of values per row. */
export type HogQLResult = { columns: string[]; results: unknown[][] };

/** What the server needs from PostHog. `posthogApi` builds the real one. */
export type PosthogApi = {
  /** Runs a HogQL query; `{name}` placeholders in the query take their value from `values`. */
  query(hogql: string, values?: Record<string, unknown>): Promise<HogQLResult>;
  /** Lists the event definitions (event names PostHog has seen), filtered by `search`. */
  eventDefinitions(options: {
    search?: string;
    limit: number;
  }): Promise<{ name: string; lastSeenAt: string | null }[]>;
};

/**
 * The PostHog API client, over `fetch`. `apiKey` is a personal API key (phx_…) with read
 * access to queries and event definitions; the project key (phc_…) can only send events.
 */
export function posthogApi({
  projectId,
  apiKey,
  host = POSTHOG_API_HOST,
  fetch = globalThis.fetch,
}: {
  projectId: string;
  apiKey: string;
  host?: string;
  fetch?: typeof globalThis.fetch;
}): PosthogApi {
  const base = `${host}/api/projects/${encodeURIComponent(projectId)}`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };

  async function send(url: string, init: RequestInit = {}) {
    const response = await fetch(url, { ...init, headers });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 300);
      throw new Error(`PostHog answered ${response.status}: ${detail}`);
    }
    return response.json();
  }

  return {
    async query(hogql, values = {}) {
      const body = await send(`${base}/query/`, {
        method: "POST",
        body: JSON.stringify({
          query: { kind: "HogQLQuery", query: hogql, values },
          name: "workbot-mcp",
        }),
      });
      return HogQLResultSchema.parse(body);
    },
    async eventDefinitions({ search, limit }) {
      const params = new URLSearchParams({ limit: String(limit) });
      if (search) params.set("search", search);
      const body = EventDefinitionsSchema.parse(
        await send(`${base}/event_definitions/?${params}`),
      );
      return body.results.map(({ name, last_seen_at }) => ({
        name,
        lastSeenAt: last_seen_at ?? null,
      }));
    },
  };
}

const HogQLResultSchema = z.object({
  columns: z.array(z.string()),
  results: z.array(z.array(z.unknown())),
});

const EventDefinitionsSchema = z.object({
  results: z.array(
    z.object({ name: z.string(), last_seen_at: z.string().nullish() }),
  ),
});

/** The properties WorkBot sent, without PostHog's own `$`-prefixed ones. */
export function withoutPosthogProperties(
  properties: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties).filter(([key]) => !key.startsWith("$")),
  );
}

/** HogQL returns `properties` as a JSON string; anything unreadable becomes {}. */
function parseProperties(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? safeJson(value) : value;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Turns a HogQL answer into objects keyed by column name. */
function rows({ columns, results }: HogQLResult) {
  return results.map((row) =>
    Object.fromEntries(columns.map((column, i) => [column, row[i]])),
  );
}

function result(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

/** A plain-text answer, for tools that reply in a sentence. */
function sentence(text: string): CallToolResult {
  return { content: [{ type: "text", text }] };
}

function failure(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The ISO timestamp `minutes` before `now`. */
function minutesAgo(minutes: number, now = new Date()): string {
  return new Date(now.getTime() - minutes * 60_000).toISOString();
}

export function posthogServer(api: PosthogApi): McpServer {
  const server = new McpServer({ name: "workbot-posthog", version: "0.1.0" });

  server.registerTool(
    "get-events",
    {
      title: "Get recent events",
      description: `Recent events from WorkBot's PostHog project, newest first, up to ${MAX_EVENTS}. Filter by event name, by visitor (distinct id), and by a time window: after/before as ISO timestamps, or the last N minutes. Properties exclude PostHog's own $ ones.`,
      inputSchema: {
        event: z
          .string()
          .min(1)
          .optional()
          .describe("Event name, e.g. request_submitted or $pageview"),
        distinctId: z
          .string()
          .min(1)
          .optional()
          .describe("Only this visitor's events"),
        after: z.iso
          .datetime({ offset: true })
          .optional()
          .describe("Only events at or after this ISO timestamp"),
        before: z.iso
          .datetime({ offset: true })
          .optional()
          .describe("Only events before this ISO timestamp"),
        minutes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Only events in the last N minutes (instead of after)"),
        limit: z.number().int().min(1).max(MAX_EVENTS).default(20),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ event, distinctId, after, before, minutes, limit }) => {
      const since = minutes ? minutesAgo(minutes) : after;
      const where = [
        event && "event = {event}",
        distinctId && "distinct_id = {distinctId}",
        since && "timestamp >= toDateTime({since})",
        before && "timestamp < toDateTime({before})",
      ].filter(Boolean);
      try {
        const events = rows(
          await api.query(
            `SELECT event, distinct_id, timestamp, properties FROM events${
              where.length ? ` WHERE ${where.join(" AND ")}` : ""
            } ORDER BY timestamp DESC LIMIT {limit}`,
            { event, distinctId, since, before, limit },
          ),
        ).map((row) => ({
          event: row.event,
          distinctId: row.distinct_id,
          timestamp: row.timestamp,
          properties: withoutPosthogProperties(parseProperties(row.properties)),
        }));
        return result({ count: events.length, events });
      } catch (error) {
        return failure(`Could not get events: ${message(error)}`);
      }
    },
  );

  server.registerTool(
    "get-event-definitions",
    {
      title: "Event names",
      description:
        "The event names PostHog has seen in WorkBot's project, with when each was last seen. Optionally only names containing `search`.",
      inputSchema: {
        search: z
          .string()
          .min(1)
          .optional()
          .describe("Only names containing this"),
        limit: z.number().int().min(1).max(500).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ search, limit }) => {
      try {
        const definitions = await api.eventDefinitions({ search, limit });
        return result({ count: definitions.length, events: definitions });
      } catch (error) {
        return failure(`Could not list event names: ${message(error)}`);
      }
    },
  );

  server.registerTool(
    "check-event-fired",
    {
      title: "Did an event fire?",
      description:
        "Answers in one sentence whether an event was captured in the last N minutes, with how many times and when last.",
      inputSchema: {
        event: z.string().min(1).describe("Event name, e.g. request_submitted"),
        minutes: z.number().int().positive().max(10_080).default(60),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ event, minutes }) => {
      try {
        const [row] = rows(
          await api.query(
            "SELECT count() AS fired, max(timestamp) AS last FROM events WHERE event = {event} AND timestamp >= toDateTime({since})",
            { event, since: minutesAgo(minutes) },
          ),
        );
        const fired = Number(row?.fired ?? 0);
        const window = `the last ${minutes} minute${minutes === 1 ? "" : "s"}`;
        return sentence(
          fired > 0
            ? `Yes: "${event}" was captured ${fired} time${fired === 1 ? "" : "s"} in ${window}, most recently at ${row?.last}.`
            : `No: "${event}" was not captured in ${window}.`,
        );
      } catch (error) {
        return failure(`Could not check "${event}": ${message(error)}`);
      }
    },
  );

  return server;
}

/** The name WB-20 uses. */
export { posthogServer as postHogServer };
