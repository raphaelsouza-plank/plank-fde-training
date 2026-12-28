import "server-only";

import { z } from "zod";

import { customer, ids, labelsOf } from "./customer.ts";
import { query } from "./db.ts";
import {
  PRIORITIES,
  requestModel,
  STATUSES,
  type NewRequestInput,
  type Priority,
  type RequestFilters,
  type Status,
  type Team,
  type WorkRequest,
} from "./request-model.ts";
import { fromRequest, upsertTicket } from "./unified.ts";

/** The served customer's teams, in its order. */
export const TEAMS = ids(customer.teams);
/** How each team reads in the UI. */
export const TEAM_LABELS: Record<Team, string> = labelsOf(customer.teams);

/**
 * The request schemas for the served customer's teams: a request for a team it doesn't
 * have is refused before it reaches the database, from the form, the chat or the API.
 */
export const { NewRequestSchema, WorkRequestSchema, RequestFiltersSchema } =
  requestModel(TEAMS);

/** Reads the filters from a page's search params; anything not understood is ignored. */
export function parseRequestFilters(
  searchParams: Record<string, string | string[] | undefined>,
): RequestFilters {
  return RequestFiltersSchema.parse(searchParams);
}

/**
 * Queries over the stored work requests, in the `requests` table (see
 * `src/lib/schema.ts`). Every row read back is parsed through WorkRequestSchema, so
 * callers only ever see valid requests. The model itself is `src/lib/request-model.ts`.
 * Each request is also kept as a ticket (`workbot#<id>`, src/lib/unified.ts), written
 * when it is created and whenever its status changes, so find_ticket finds it.
 */

/** The request columns, named as WorkRequestSchema expects. */
const COLUMNS = `id, title, details, team, priority, status, created_at AS "createdAt"`;

/** Parses rows from the database into requests; a row that does not fit throws. */
function toRequests(rows: unknown[]): WorkRequest[] {
  return rows.map((row) => WorkRequestSchema.parse(row));
}

/** Ids are uuids; anything else cannot match a row, and Postgres would reject it. */
function isId(id: string): boolean {
  return z.uuid().safeParse(id).success;
}

/**
 * Validates the input with NewRequestSchema, stores it as an open request and returns
 * it. Throws a ZodError on invalid input and stores nothing; callers that need field
 * errors should use `NewRequestSchema.safeParse` first.
 */
export async function createRequest(
  input: NewRequestInput,
): Promise<WorkRequest> {
  const { title, details, team, priority } = NewRequestSchema.parse(input);
  const rows = await query(
    `INSERT INTO requests (id, title, details, team, priority, status)
     VALUES ($1, $2, $3, $4, $5, 'open')
     RETURNING ${COLUMNS}`,
    [crypto.randomUUID(), title, details, team, priority],
  );
  const request = toRequests(rows)[0]!;
  await upsertTicket(fromRequest(request));
  return request;
}

/** The stored requests that match every given filter (all of them by default), newest first. */
/** Open requests created `days` or more ago, oldest first: what the reminders check on. */
export async function openRequestsOlderThan(
  days: number,
): Promise<WorkRequest[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM requests
     WHERE status = 'open' AND created_at <= now() - make_interval(days => $1)
     ORDER BY created_at`,
    [days],
  );
  return toRequests(rows);
}

export async function listRequests({
  team,
  status,
}: RequestFilters = {}): Promise<WorkRequest[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM requests
     WHERE ($1::text IS NULL OR team = $1) AND ($2::text IS NULL OR status = $2)
     ORDER BY created_at DESC, seq DESC`,
    [team ?? null, status ?? null],
  );
  return toRequests(rows);
}

/**
 * Checks every request against the copy and stores, as a ticket (`fromRequest`), each
 * one whose ticket was never written; a request already there is left as it is (its own
 * writes keep it current). Returns how many it stored.
 */
export async function syncRequests(): Promise<number> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM requests
     WHERE NOT EXISTS (SELECT 1 FROM tickets WHERE tickets.id = 'workbot#' || requests.id)
     ORDER BY created_at, seq`,
  );
  const missing = toRequests(rows);
  for (const request of missing) await upsertTicket(fromRequest(request));
  return missing.length;
}

/** The stored request with this id, or undefined when there is none. */
export async function getRequest(id: string): Promise<WorkRequest | undefined> {
  if (!isId(id)) return undefined;
  const rows = await query(`SELECT ${COLUMNS} FROM requests WHERE id = $1`, [
    id,
  ]);
  return toRequests(rows)[0];
}

/** What can change on a stored request. Today that is only its status. */
export type RequestChanges = { status: Status };

/**
 * Applies the changes to the request with this id and returns the updated request, or
 * undefined (changing nothing) when there is none.
 */
export async function updateRequest(
  id: string,
  { status }: RequestChanges,
): Promise<WorkRequest | undefined> {
  if (!isId(id)) return undefined;
  const rows = await query(
    `UPDATE requests SET status = $2 WHERE id = $1
     RETURNING ${COLUMNS}, now() AS "changedAt"`,
    [id, z.enum(STATUSES).parse(status)],
  );
  const request = toRequests(rows)[0];
  // The database's clock, as created_at is: an app clock behind it would make the
  // ticket's update look older than its row, and it would be dropped.
  if (request) {
    await upsertTicket(fromRequest(request, rows[0]!.changedAt as Date));
  }
  return request;
}

const CountRowSchema = z.object({
  status: z.enum(STATUSES),
  count: z.number(),
});

/** How many stored requests have each status. Every status is present, 0 if none. */
export async function countRequestsByStatus(): Promise<Record<Status, number>> {
  const counts = Object.fromEntries(
    STATUSES.map((status) => [status, 0]),
  ) as Record<Status, number>;
  const rows = await query(
    `SELECT status, count(*)::int AS count FROM requests GROUP BY status`,
  );
  for (const row of rows) {
    const { status, count } = CountRowSchema.parse(row);
    counts[status] = count;
  }
  return counts;
}

/** How many requests there are, split each way, and the newest few. */
export type RequestSummary = {
  total: number;
  byStatus: Record<Status, number>;
  byTeam: Record<Team, number>;
  byPriority: Record<Priority, number>;
  /** The LATEST_IN_SUMMARY newest requests, newest first. */
  latest: WorkRequest[];
};

export const LATEST_IN_SUMMARY = 10;

// One row per group of the grouping sets: which column it groups by shows in the
// grouping bits (0 for the grouped column, 1 for the others), and the empty set is the
// total.
const SummaryRowSchema = z.object({
  byStatus: z.number(),
  byTeam: z.number(),
  byPriority: z.number(),
  status: z.enum(STATUSES).nullable(),
  team: z.enum(TEAMS).nullable(),
  priority: z.enum(PRIORITIES).nullable(),
  count: z.number(),
});

const zeros = <Key extends string>(keys: readonly Key[]) =>
  Object.fromEntries(keys.map((key) => [key, 0])) as Record<Key, number>;

/**
 * The requests in figures: the total and the counts by status, team and priority, from
 * one grouped query (every value present, 0 if none), and the 10 newest requests.
 */
export async function requestSummary(): Promise<RequestSummary> {
  const [rows, latest] = await Promise.all([
    query(
      `SELECT GROUPING(status) AS "byStatus", GROUPING(team) AS "byTeam",
              GROUPING(priority) AS "byPriority", status, team, priority,
              count(*)::int AS count
       FROM requests
       GROUP BY GROUPING SETS ((status), (team), (priority), ())`,
    ),
    query(
      `SELECT ${COLUMNS} FROM requests ORDER BY created_at DESC, seq DESC LIMIT $1`,
      [LATEST_IN_SUMMARY],
    ),
  ]);

  const summary: RequestSummary = {
    total: 0,
    byStatus: zeros(STATUSES),
    byTeam: zeros(TEAMS),
    byPriority: zeros(PRIORITIES),
    latest: toRequests(latest),
  };
  for (const row of rows) {
    const group = SummaryRowSchema.parse(row);
    if (group.byStatus === 0 && group.status) {
      summary.byStatus[group.status] = group.count;
    } else if (group.byTeam === 0 && group.team) {
      summary.byTeam[group.team] = group.count;
    } else if (group.byPriority === 0 && group.priority) {
      summary.byPriority[group.priority] = group.count;
    } else if (group.byStatus + group.byTeam + group.byPriority === 3) {
      summary.total = group.count;
    }
  }
  return summary;
}
