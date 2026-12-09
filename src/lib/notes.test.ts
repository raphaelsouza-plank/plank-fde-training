import { beforeEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";

import { query } from "@/lib/db";
import {
  listNotes,
  MAX_NOTES_PER_DAY,
  NOTE_TITLE_MAX_LENGTH,
  NoteLimitError,
  saveNote,
} from "@/lib/notes";

// The unit project runs against an in-memory database; every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM notes");
});

const ANA = "ana@example.com";
const BEN = "ben@example.com";

describe("saveNote", () => {
  it("stores the trimmed title and content for its owner in the notes table", async () => {
    const note = await saveNote(ANA, {
      title: "  Refund question ",
      content: "\tAsk Finance about the support agent limit.  ",
    });

    expect(note).toMatchObject({
      title: "Refund question",
      content: "Ask Finance about the support agent limit.",
    });
    expect(note.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(note.createdAt).toBeInstanceOf(Date);

    const rows = await query("SELECT id, owner, title, content FROM notes");
    expect(rows).toEqual([
      {
        id: note.id,
        owner: ANA,
        title: "Refund question",
        content: "Ask Finance about the support agent limit.",
      },
    ]);
  });

  it.each([
    ["an empty title", ANA, { title: " ", content: "x" }],
    ["empty content", ANA, { title: "x", content: "" }],
    [
      "a title over the maximum length",
      ANA,
      { title: "x".repeat(NOTE_TITLE_MAX_LENGTH + 1), content: "x" },
    ],
    ["an empty owner", "  ", { title: "x", content: "x" }],
  ])("rejects %s and stores nothing", async (_, owner, input) => {
    await expect(saveNote(owner, input)).rejects.toThrow(ZodError);
    expect(await query("SELECT id FROM notes")).toEqual([]);
  });
});

describe(`the daily cap of ${MAX_NOTES_PER_DAY} notes`, () => {
  it("refuses the next note once an owner reaches the cap, and stores nothing", async () => {
    for (let n = 1; n <= MAX_NOTES_PER_DAY; n += 1) {
      await saveNote(ANA, { title: `Note ${n}`, content: "x" });
    }
    await expect(
      saveNote(ANA, { title: "One too many", content: "x" }),
    ).rejects.toThrow(NoteLimitError);
    await expect(
      saveNote(ANA, { title: "One too many", content: "x" }),
    ).rejects.toThrow(`at most ${MAX_NOTES_PER_DAY} notes a day`);
    expect(
      await query("SELECT count(*)::int AS n FROM notes WHERE owner = $1", [
        ANA,
      ]),
    ).toEqual([{ n: MAX_NOTES_PER_DAY }]);
  });

  it("counts each owner separately", async () => {
    for (let n = 1; n <= MAX_NOTES_PER_DAY; n += 1) {
      await saveNote(ANA, { title: `Note ${n}`, content: "x" });
    }
    await expect(
      saveNote(BEN, { title: "Ben's first", content: "x" }),
    ).resolves.toMatchObject({ title: "Ben's first" });
  });

  it("counts only the last 24 hours", async () => {
    for (let n = 1; n <= MAX_NOTES_PER_DAY; n += 1) {
      await saveNote(ANA, { title: `Old ${n}`, content: "x" });
    }
    await query(
      "UPDATE notes SET created_at = now() - interval '25 hours' WHERE owner = $1",
      [ANA],
    );
    await expect(
      saveNote(ANA, { title: "Today", content: "x" }),
    ).resolves.toMatchObject({ title: "Today" });
  });
});

describe("listNotes", () => {
  it("lists only the owner's notes, newest first, up to the limit", async () => {
    await saveNote(ANA, { title: "First", content: "one" });
    await saveNote(BEN, { title: "Ben's", content: "two" });
    await saveNote(ANA, { title: "Second", content: "three" });

    expect((await listNotes(ANA)).map((note) => note.title)).toEqual([
      "Second",
      "First",
    ]);
    expect((await listNotes(ANA, 1)).map((note) => note.title)).toEqual([
      "Second",
    ]);
  });
});
