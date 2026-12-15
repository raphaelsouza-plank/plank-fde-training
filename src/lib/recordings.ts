import "server-only";

import { z } from "zod";

import { query } from "@/lib/db";
import { type Scene, type Span } from "@/lib/video";

/**
 * Recordings attached to a request, in the `recordings` table (see `src/lib/schema.ts`):
 * the file's name, its length, a note per frame (`scenes`) and the timeline (`summary`),
 * never the video itself. Every row read back is parsed through RecordingSchema.
 */

const SceneSchema = z.object({ at: z.number(), text: z.string() });
const SpanSchema = z.object({
  from: z.number(),
  to: z.number(),
  text: z.string(),
});

export const RecordingSchema = z.object({
  id: z.uuid(),
  requestId: z.uuid(),
  name: z.string(),
  seconds: z.number().nullable(),
  scenes: z.array(SceneSchema),
  summary: z.array(SpanSchema),
  createdAt: z.coerce.date(),
});

export type Recording = z.infer<typeof RecordingSchema>;

/** What saveRecording stores. */
export type NewRecording = {
  requestId: string;
  name: string;
  seconds: number | null;
  scenes: Scene[];
  summary: Span[];
};

const COLUMNS = `id, request_id AS "requestId", name, seconds, scenes, summary, created_at AS "createdAt"`;

function toRecordings(rows: unknown[]): Recording[] {
  return rows.map((row) => RecordingSchema.parse(row));
}

/** Ids are uuids; anything else cannot match a row, and Postgres would reject it. */
function isId(id: string): boolean {
  return z.uuid().safeParse(id).success;
}

/**
 * Stores a recording's notes and timeline for a request and returns it. The scenes and
 * the timeline are bound as the arrays themselves: postgres.js and PGlite both serialize
 * a value bound to a jsonb column, so a JSON string would be encoded twice.
 */
export async function saveRecording(
  recording: NewRecording,
): Promise<Recording> {
  const rows = await query(
    `INSERT INTO recordings (id, request_id, name, seconds, scenes, summary)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${COLUMNS}`,
    [
      crypto.randomUUID(),
      recording.requestId,
      recording.name,
      recording.seconds,
      recording.scenes,
      recording.summary,
    ],
  );
  return toRecordings(rows)[0]!;
}

/** A request's recordings, oldest first, as they were attached. */
export async function listRecordings(requestId: string): Promise<Recording[]> {
  if (!isId(requestId)) return [];
  const rows = await query(
    `SELECT ${COLUMNS} FROM recordings
     WHERE request_id = $1
     ORDER BY created_at, seq`,
    [requestId],
  );
  return toRecordings(rows);
}

/** One recording by its id, or undefined when there is none. */
export async function getRecording(id: string): Promise<Recording | undefined> {
  if (!isId(id)) return undefined;
  const rows = await query(`SELECT ${COLUMNS} FROM recordings WHERE id = $1`, [
    id,
  ]);
  return toRecordings(rows)[0];
}
