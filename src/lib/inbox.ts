import "server-only";

import { z } from "zod";

import { query } from "@/lib/db";
import { DOCUMENT_KINDS } from "@/lib/document-model";
import { type Source } from "@/lib/extract";
import { MEDIA_TYPES, type MediaType } from "@/lib/files";

/**
 * The inbox: documents the document-approval workflow reads, reviews and files, in the
 * `inbox` table (see `src/lib/schema.ts`). A row keeps the file's bytes, so every step
 * reads them from here (a step's result stays small, and a replay finds the same bytes),
 * and where the workflow is, so pages read the database, never the engine.
 */

/**
 * Where a document is: received, extracted, awaiting_review (doubtful fields wait for a
 * person), then stored (filed as a request), rejected, expired (no review in time) or
 * failed (the run used up its retries).
 */
export const INBOX_STATUSES = [
  "received",
  "extracted",
  "awaiting_review",
  "stored",
  "rejected",
  "expired",
  "failed",
] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

/** The statuses a run ends at; a document at one of them may lose its original. */
export const ENDED_STATUSES = [
  "stored",
  "rejected",
  "expired",
  "failed",
] as const satisfies readonly InboxStatus[];

export const InboxItemSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  mediaType: z.enum(MEDIA_TYPES),
  uploadedBy: z.string(),
  status: z.enum(INBOX_STATUSES),
  kind: z.enum(DOCUMENT_KINDS).nullable(),
  record: z.record(z.string(), z.unknown()).nullable(),
  confidence: z.record(z.string(), z.number()).nullable(),
  review: z.array(z.string()).nullable(),
  requestId: z.uuid().nullable(),
  error: z.string().nullable(),
  /** False once retention deleted the original (src/lib/retention.ts). */
  original: z.boolean(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
});
/** A row without its bytes: fileOf reads those. */
export type InboxItem = z.infer<typeof InboxItemSchema>;

const COLUMNS = `id, name, media_type AS "mediaType", uploaded_by AS "uploadedBy", status,
  kind, record, confidence, review, request_id AS "requestId", error,
  bytes IS NOT NULL AS original, created_at AS "createdAt", updated_at AS "updatedAt"`;

function isId(id: string): boolean {
  return z.uuid().safeParse(id).success;
}

/** The most files one upload keeps. */
export const MAX_UPLOAD_FILES = 10;
/** Who uploads from the inbox page, until WorkBot has users. */
export const INBOX_UPLOADER = "admin";

/** The longest name and uploader kept. */
const TEXT_MAX_LENGTH = 200;

/**
 * Takes in a document: its file's name, type and bytes, and who sent it (a name or an
 * email, as given). The row starts at received.
 */
export async function receive(document: {
  name: string;
  mediaType: MediaType;
  bytes: Uint8Array;
  uploadedBy: string;
}): Promise<InboxItem> {
  const rows = await query(
    `INSERT INTO inbox (id, name, media_type, bytes, uploaded_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${COLUMNS}`,
    [
      crypto.randomUUID(),
      document.name.trim().slice(0, TEXT_MAX_LENGTH) || "Document",
      document.mediaType,
      document.bytes,
      document.uploadedBy.trim().slice(0, TEXT_MAX_LENGTH) || "unknown",
    ],
  );
  return InboxItemSchema.parse(rows[0]);
}

/**
 * A row's file as a source for content(), or undefined for no such row. Throws for a
 * row whose original retention deleted, which only an ended run can have.
 */
export async function fileOf(
  id: string,
): Promise<Extract<Source, { kind: "file" }> | undefined> {
  if (!isId(id)) return undefined;
  const [row] = await query(
    `SELECT media_type AS "mediaType", bytes FROM inbox WHERE id = $1`,
    [id],
  );
  if (!row) return undefined;
  const { mediaType, bytes } = row as {
    mediaType: MediaType;
    bytes: Uint8Array | null;
  };
  if (!bytes) throw new Error(`The original of document ${id} was deleted.`);
  return { kind: "file", data: new Uint8Array(bytes), mediaType };
}

/** One row, without its bytes, or undefined. */
export async function getItem(id: string): Promise<InboxItem | undefined> {
  if (!isId(id)) return undefined;
  const [row] = await query(`SELECT ${COLUMNS} FROM inbox WHERE id = $1`, [id]);
  return row ? InboxItemSchema.parse(row) : undefined;
}

/** What a step may change on a row. */
export type InboxUpdate = Partial<
  Pick<
    InboxItem,
    | "status"
    | "kind"
    | "record"
    | "confidence"
    | "review"
    | "requestId"
    | "error"
  >
>;

const UPDATE_COLUMNS: Record<keyof InboxUpdate, string> = {
  status: "status",
  kind: "kind",
  record: "record",
  confidence: "confidence",
  review: "review",
  requestId: "request_id",
  error: "error",
};

/**
 * Writes a step's outcome to its row and returns the row, or undefined for no such row.
 * The record, confidence and review are bound as the values themselves (jsonb).
 */
export async function updateItem(
  id: string,
  update: InboxUpdate,
): Promise<InboxItem | undefined> {
  if (!isId(id)) return undefined;
  const entries = Object.entries(update).filter(
    ([, value]) => value !== undefined,
  ) as [keyof InboxUpdate, unknown][];
  const sets = entries.map(
    ([key], index) => `${UPDATE_COLUMNS[key]} = $${index + 2}`,
  );
  const [row] = await query(
    `UPDATE inbox SET ${[...sets, "updated_at = now()"].join(", ")}
     WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, ...entries.map(([, value]) => value)],
  );
  return row ? InboxItemSchema.parse(row) : undefined;
}

/**
 * Removes a row and its bytes: for an upload the workflow never heard of, when sending
 * its event failed. True when there was one.
 */
export async function deleteItem(id: string): Promise<boolean> {
  if (!isId(id)) return false;
  const rows = await query(`DELETE FROM inbox WHERE id = $1 RETURNING id`, [
    id,
  ]);
  return rows.length > 0;
}

/** The inbox, newest first, or only the rows at `status`; at most 100. */
export async function listInbox(status?: InboxStatus): Promise<InboxItem[]> {
  const rows = status
    ? await query(
        `SELECT ${COLUMNS} FROM inbox WHERE status = $1
         ORDER BY created_at DESC, seq DESC LIMIT 100`,
        [status],
      )
    : await query(
        `SELECT ${COLUMNS} FROM inbox ORDER BY created_at DESC, seq DESC LIMIT 100`,
      );
  return rows.map((row) => InboxItemSchema.parse(row));
}

/**
 * The rows that have awaited review for `hours` or longer, oldest first: what the
 * reminders nudge.
 */
export async function waitingSince(hours: number): Promise<InboxItem[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM inbox
     WHERE status = 'awaiting_review'
       AND updated_at <= now() - make_interval(hours => $1)
     ORDER BY updated_at, seq`,
    [hours],
  );
  return rows.map((row) => InboxItemSchema.parse(row));
}
