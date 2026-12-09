import "server-only";

import { z } from "zod";

import { query, type Row } from "@/lib/db";

/**
 * Notes the `save_note` tool keeps, in the `notes` table (see `src/lib/schema.ts`). The
 * curriculum's version writes a JSON file; WorkBot already has a database, so the notes
 * go there, through `query()` like every other table.
 */

export const NOTE_TITLE_MAX_LENGTH = 200;
export const NOTE_CONTENT_MAX_LENGTH = 20_000;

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

/** Validates and stores a note; throws a ZodError on an empty or too long field. */
export async function saveNote(input: NewNote): Promise<Note> {
  const { title, content } = NewNoteSchema.parse(input);
  const rows = await query(
    `INSERT INTO notes (id, title, content) VALUES ($1, $2, $3) RETURNING ${COLUMNS}`,
    [crypto.randomUUID(), title, content],
  );
  return toNote(rows[0]!);
}

/** Every stored note, newest first. */
export async function listNotes(): Promise<Note[]> {
  const rows = await query(
    `SELECT ${COLUMNS} FROM notes ORDER BY created_at DESC, seq DESC`,
  );
  return rows.map(toNote);
}
