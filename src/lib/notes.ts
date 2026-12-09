import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too (`pnpm chat`
// runs it with --conditions=react-server, under which `server-only` is an empty module).
import { query, type Row } from "./db.ts";

/**
 * Notes the `save_note` tool keeps, in the `notes` table (see `src/lib/schema.ts`). The
 * curriculum's version writes a JSON file; WorkBot already has a database, so the notes
 * go there, through `query()` like every other table.
 *
 * Every note belongs to an owner, the id of the person the tool loop runs for, and one
 * owner can save at most `MAX_NOTES_PER_DAY` notes in any 24 hours, so a model steered by
 * injected text can't fill the table.
 */

export const NOTE_TITLE_MAX_LENGTH = 200;
export const NOTE_CONTENT_MAX_LENGTH = 20_000;
export const MAX_NOTES_PER_DAY = 20;

/** The person a note belongs to; never empty. */
export const NoteOwnerSchema = z.string().trim().min(1).max(200);

/** An owner reached MAX_NOTES_PER_DAY; nothing was saved. */
export class NoteLimitError extends Error {
  override name = "NoteLimitError";
}

export const NewNoteSchema = z.object({
  title: z.string().trim().min(1).max(NOTE_TITLE_MAX_LENGTH),
  content: z.string().trim().min(1).max(NOTE_CONTENT_MAX_LENGTH),
});

export type NewNote = z.input<typeof NewNoteSchema>;

export type Note = {
  id: string;
  title: string;
  content: string;
  createdAt: Date;
};

const COLUMNS = "id, title, content, created_at";

function toNote(row: Row): Note {
  return {
    id: String(row.id),
    title: String(row.title),
    content: String(row.content),
    createdAt: new Date(row.created_at as string | Date),
  };
}

/**
 * Validates and stores a note for `owner`. Throws a ZodError on an empty or too long
 * field, and a NoteLimitError when the owner already saved MAX_NOTES_PER_DAY notes in the
 * last 24 hours.
 */
export async function saveNote(owner: string, input: NewNote): Promise<Note> {
  const id = NoteOwnerSchema.parse(owner);
  const { title, content } = NewNoteSchema.parse(input);
  // One statement checks the count and inserts, so the cap holds without a second round trip.
  const rows = await query(
    `INSERT INTO notes (id, owner, title, content)
     SELECT $1, $2, $3, $4
     WHERE (
       SELECT count(*) FROM notes
       WHERE owner = $2 AND created_at > now() - interval '1 day'
     ) < $5
     RETURNING ${COLUMNS}`,
    [crypto.randomUUID(), id, title, content, MAX_NOTES_PER_DAY],
  );
  if (rows.length === 0) {
    throw new NoteLimitError(
      `You can save at most ${MAX_NOTES_PER_DAY} notes a day; nothing was saved. Try again tomorrow.`,
    );
  }
  return toNote(rows[0]!);
}

/** The owner's notes, newest first, at most `limit` of them. */
export async function listNotes(owner: string, limit = 50): Promise<Note[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM notes WHERE owner = $1
     ORDER BY created_at DESC, seq DESC LIMIT $2`,
    [NoteOwnerSchema.parse(owner), limit],
  );
  return rows.map(toNote);
}
