import { beforeEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { query } from "@/lib/db";
import { listNotes, NOTE_TITLE_MAX_LENGTH, saveNote } from "@/lib/notes";

// The unit project runs against an in-memory database; every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM notes");
});

describe("saveNote", () => {
  it("stores the trimmed title and content in the notes table", async () => {
    const note = await saveNote({
      title: "  Refund question ",
      content: "\tAsk Finance about the support agent limit.  ",
    });

    expect(note).toMatchObject({
      title: "Refund question",
      content: "Ask Finance about the support agent limit.",
    });
    expect(note.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(note.createdAt).toBeInstanceOf(Date);

    const rows = await query("SELECT id, title, content FROM notes");
    expect(rows).toEqual([
      {
        id: note.id,
        title: "Refund question",
        content: "Ask Finance about the support agent limit.",
      },
    ]);
  });

  it.each([
    ["an empty title", { title: " ", content: "x" }],
    ["empty content", { title: "x", content: "" }],
    [
      "a title over the maximum length",
      { title: "x".repeat(NOTE_TITLE_MAX_LENGTH + 1), content: "x" },
    ],
  ])("rejects %s and stores nothing", async (_, input) => {
    await expect(saveNote(input)).rejects.toThrow(ZodError);
    expect(await listNotes()).toEqual([]);
  });
});

describe("listNotes", () => {
  it("lists every note, newest first", async () => {
    await saveNote({ title: "First", content: "one" });
    await saveNote({ title: "Second", content: "two" });

    expect((await listNotes()).map((note) => note.title)).toEqual([
      "Second",
      "First",
    ]);
  });
});
