import "server-only";

import { z } from "zod";

import { query } from "@/lib/db";
import {
  NewRequestSchema,
  STATUSES,
  WorkRequestSchema,
  type NewRequestInput,
  type RequestFilters,
  type Status,
  type WorkRequest,
} from "@/lib/request-model";

/**
 * Queries over the stored work requests, in the `requests` table (see
 * `src/lib/schema.ts`). Every row read back is parsed through WorkRequestSchema, so
 * callers only ever see valid requests. The model itself is `src/lib/request-model.ts`.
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
  return toRequests(rows)[0]!;
}

/** The stored requests that match every given filter (all of them by default), newest first. */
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
    `UPDATE requests SET status = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, z.enum(STATUSES).parse(status)],
  );
  return toRequests(rows)[0];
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
