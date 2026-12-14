import { statSync, utimesSync } from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { query } from "./db";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embeddings";
import {
  chunksOf,
  find,
  getDocument,
  grep,
  GREP_LIMIT,
  indexKnowledge,
  listDocuments,
  parseDocument,
  readSection,
} from "./knowledge";

/**
 * A fake embedder that needs no API: each word adds 1 to one of 1,024 buckets, so texts
 * sharing words point the same way and cosine similarity follows word overlap.
 */
function wordEmbedder(): Embedder & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    model: "fake-words",
    dimensions: EMBEDDING_DIMENSIONS,
    calls,
    async embed(texts) {
      calls.push(texts);
      return texts.map((text) => {
        const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
        for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
          let hash = 0;
          for (const char of word)
            hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
          vector[hash % EMBEDDING_DIMENSIONS]! += 1;
        }
        vector[0]! += 0.001; // never all zeros
        return vector;
      });
    },
  };
}

const DOCUMENT = parseDocument(
  "manuals",
  "booking-meeting-rooms",
  `---
title: Booking Meeting Rooms
owner: operations
updated: "2026-12-14"
---

Rooms are shared, so book them and give them back.

## Booking a meeting room in the calendar

Book it in the calendar, for at most **2 hours**.

### Rooms with screens

Rooms 3 and 4 have screens.

## Releasing a meeting room you don't use

Release it if nobody shows up in 10 minutes.

\`\`\`
## not a heading, inside a code block
\`\`\`
`,
);

describe("chunksOf", () => {
  it("cuts a document into its opening paragraph and one chunk per ## heading, keeping ### inside", () => {
    const chunks = chunksOf(DOCUMENT);

    expect(
      chunks.map(({ id, heading, position }) => ({ id, heading, position })),
    ).toEqual([
      {
        id: "manuals/booking-meeting-rooms#0",
        heading: "Booking Meeting Rooms",
        position: 0,
      },
      {
        id: "manuals/booking-meeting-rooms#1",
        heading: "Booking a meeting room in the calendar",
        position: 1,
      },
      {
        id: "manuals/booking-meeting-rooms#2",
        heading: "Releasing a meeting room you don't use",
        position: 2,
      },
    ]);
    expect(chunks[1]!.content).toBe(
      "Book it in the calendar, for at most **2 hours**.\n\n### Rooms with screens\n\nRooms 3 and 4 have screens.",
    );
    // A ## inside a fenced code block stays in its chunk.
    expect(chunks[2]!.content).toContain("## not a heading");
    for (const chunk of chunks) {
      expect(chunk).toMatchObject({
        path: "manuals/booking-meeting-rooms",
        section: "manuals",
        title: "Booking Meeting Rooms",
      });
    }
  });

  it("starts with the first ## heading when there is no opening paragraph", () => {
    const refunds = getDocument("policies/refunds")!;
    expect(chunksOf(refunds)[0]!.heading).toBe("Purpose of the refunds policy");
  });
});

describe("reading the documents", () => {
  it("parses each section once, and again only when one of its files changes", () => {
    const first = readSection("faq");
    expect(readSection("faq")[0]).toBe(first[0]);

    // Touch a file: same text, a new modification time.
    const file = path.join(
      process.cwd(),
      "content",
      "knowledge",
      "faq",
      "when-is-payday.md",
    );
    const { atime, mtime } = statSync(file);
    try {
      utimesSync(file, atime, new Date(mtime.getTime() + 1_000));
      const again = readSection("faq");
      expect(again[0]).not.toBe(first[0]);
      expect(again).toEqual(first);
    } finally {
      utimesSync(file, atime, mtime);
    }
  });
});

describe("listDocuments and getDocument", () => {
  it("lists every document and finds one by its path, with or without .md", () => {
    expect(listDocuments().length).toBeGreaterThan(0);
    expect(getDocument("policies/refunds")?.title).toBe("Refunds");
    expect(getDocument("policies/refunds.md")?.title).toBe("Refunds");
  });

  it("returns null for an unknown path, or one that leaves the folder", () => {
    expect(getDocument("policies/nope")).toBeNull();
    expect(getDocument("../package.json")).toBeNull();
  });
});

const QUESTION = "Can a support agent approve a $250 refund alone?";

/** The knowledge base as it is on disk, so the tests follow its content. */
const DOCUMENTS = listDocuments().length;
const CHUNKS = listDocuments().flatMap(chunksOf).length;

describe("find, by words", () => {
  beforeAll(async () => {
    // The first search builds the index from an empty chunks table.
    await find("anything", null);
    await query("DELETE FROM chunks");
  });

  it("builds the index on the first search that finds the chunks table empty", async () => {
    const result = await find(QUESTION, null);

    const [{ count }] = await query<{ count: number }>(
      "SELECT count(*)::int AS count FROM chunks",
    );
    expect(count).toBe(CHUNKS);
    expect(result.mode).toBe("words");
  });

  it("matches any of the question's words and ranks by how many match", async () => {
    const result = await find(QUESTION, null);

    expect(result.mode).toBe("words");
    expect(result.note).toBeUndefined();
    expect(result.results.length).toBeGreaterThan(0);
    expect(result.results.map((found) => found.path)).toContain(
      "policies/refunds",
    );
    const scores = result.results.map((found) => found.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    // Ranked by matched words, so the best chunk shares at least 3 of them.
    expect(scores[0]).toBeGreaterThanOrEqual(3);
  });

  it("searches only the allowed sections", async () => {
    const result = await find(QUESTION, null, ["faq", "manuals"]);

    expect(result.results.length).toBeGreaterThan(0);
    for (const found of result.results) {
      expect(["faq", "manuals"]).toContain(found.section);
    }
    expect((await find(QUESTION, null, ["it"])).results).toEqual(
      expect.not.arrayContaining([
        expect.objectContaining({ path: "policies/refunds" }),
      ]),
    );
  });

  it("finds nothing for a question with no words", async () => {
    expect((await find("?! …", null)).results).toEqual([]);
  });

  it("with an embedder over an index built without embeddings, searches by words and says why", async () => {
    const embedder = wordEmbedder();

    const result = await find(QUESTION, embedder);

    expect(result.mode).toBe("words");
    expect(result.note).toContain("no embeddings");
    expect(result.results.map((found) => found.path)).toContain(
      "policies/refunds",
    );
    // The question isn't embedded when there is nothing to compare it with.
    expect(embedder.calls).toEqual([]);
  });
});

describe("indexKnowledge", () => {
  it("replaces only a changed document's chunks, leaves the rest, and removes deleted documents", async () => {
    await indexKnowledge();
    // An "edit": the stored copy of one document no longer matches the file.
    await query(
      "UPDATE chunks SET document_hash = 'old', content = 'stale' WHERE path = 'faq/when-is-payday'",
    );
    // A marker on another document, which a rebuild must leave alone.
    await query(
      "UPDATE chunks SET heading = heading || ' (kept)' WHERE id = 'policies/refunds#0'",
    );
    // A document that no longer exists.
    await query(
      `INSERT INTO chunks (id, path, section, title, heading, position, content, document_hash)
       VALUES ('faq/gone#0', 'faq/gone', 'faq', 'Gone', 'Gone', 0, 'gone', 'x')`,
    );

    const report = await indexKnowledge();

    expect(report).toEqual({
      documents: DOCUMENTS,
      chunks: CHUNKS,
      written: 1,
      unchanged: DOCUMENTS - 1,
      removed: 1,
      embeddings: null,
    });
    const payday = await query<{ content: string }>(
      "SELECT content FROM chunks WHERE path = 'faq/when-is-payday'",
    );
    expect(payday.every((row) => row.content !== "stale")).toBe(true);
    const [kept] = await query<{ heading: string }>(
      "SELECT heading FROM chunks WHERE id = 'policies/refunds#0'",
    );
    expect(kept!.heading).toMatch(/\(kept\)$/);
    expect(await query("SELECT 1 FROM chunks WHERE path = 'faq/gone'")).toEqual(
      [],
    );
  });

  it("builds the index once when the first searches arrive together, each seeing it whole", async () => {
    await query("DELETE FROM chunks");

    const results = await Promise.all([
      find(QUESTION, null),
      find(QUESTION, null),
      find(QUESTION, null),
    ]);

    const [{ count }] = await query<{ count: number }>(
      "SELECT count(*)::int AS count FROM chunks",
    );
    expect(count).toBe(CHUNKS);
    for (const result of results) {
      expect(result.results.map((found) => found.path)).toContain(
        "policies/refunds",
      );
    }
    expect(results[1]).toEqual(results[0]);
  });

  it("leaves no stale chunks when a document's chunks are rewritten", async () => {
    // A chunk that the document no longer has, with the document's current hash.
    const [{ document_hash: hash }] = await query<{ document_hash: string }>(
      "SELECT document_hash FROM chunks WHERE path = 'faq/when-is-payday' LIMIT 1",
    );
    await query(
      `INSERT INTO chunks (id, path, section, title, heading, position, content, document_hash)
       VALUES ('faq/when-is-payday#99', 'faq/when-is-payday', 'faq', 'x', 'x', 99, 'x', 'stale')`,
    );
    expect(hash).toBeTruthy();

    const report = await indexKnowledge();

    expect(report.written).toBe(1);
    expect(
      await query("SELECT 1 FROM chunks WHERE id = 'faq/when-is-payday#99'"),
    ).toEqual([]);
  });

  it("refuses an embedder whose size isn't the column's", async () => {
    await expect(
      indexKnowledge({ ...wordEmbedder(), dimensions: 512 }),
    ).rejects.toThrow("needs a column of that size");
  });
});

describe("find, by meaning", () => {
  const embedder = wordEmbedder();

  beforeAll(async () => {
    // Every document has chunks without embeddings, so each is written again, embedded.
    const report = await indexKnowledge(embedder);
    expect(report).toMatchObject({
      written: DOCUMENTS,
      embeddings: "fake-words",
    });
  });

  it("embedded every changed chunk in one call, so the embedder can fill its batches", () => {
    expect(embedder.calls).toHaveLength(1);
    expect(embedder.calls[0]).toHaveLength(
      listDocuments().flatMap(chunksOf).length,
    );
  });

  it("falls back to words, and says why, when the question can't be embedded", async () => {
    const failing: Embedder = {
      ...wordEmbedder(),
      embed: async () => {
        throw new Error("Voyage AI answered 503");
      },
    };

    const result = await find(QUESTION, failing);

    expect(result.mode).toBe("words");
    expect(result.note).toContain("Embedding the question failed");
    expect(result.note).toContain("503");
    expect(result.results.map((found) => found.path)).toContain(
      "policies/refunds",
    );
  });

  it("doesn't embed an empty question, and embeds at most 500 characters", async () => {
    const counting = wordEmbedder();

    expect((await find("   ", counting)).results).toEqual([]);
    expect(counting.calls).toEqual([]);

    await find(`refund ${"x".repeat(2_000)}`, counting);
    expect(counting.calls[0]![0]).toHaveLength(500);
  });

  it("uses cosine search when the chunks carry embeddings", async () => {
    const result = await find(QUESTION, embedder);

    expect(result.mode).toBe("meaning");
    expect(result.note).toBeUndefined();
    expect(result.results).toHaveLength(5);
    expect(result.results.map((found) => found.path)).toContain(
      "policies/refunds",
    );
    const scores = result.results.map((found) => found.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(scores[0]).toBeLessThanOrEqual(1);
    // The question was embedded as a query.
    expect(embedder.calls.at(-1)).toEqual([QUESTION]);
  });

  it("searches only the allowed sections", async () => {
    const result = await find(QUESTION, embedder, ["people"]);

    expect(result.mode).toBe("meaning");
    for (const found of result.results) expect(found.section).toBe("people");
  });

  it("searches by words without an embedder, even over embedded chunks", async () => {
    expect((await find(QUESTION, null)).mode).toBe("words");
  });
});

describe("grep", () => {
  it("finds the raw lines that match a pattern, front matter included, with their line numbers", () => {
    const matches = grep("\\$200", "policies/refunds");

    expect(matches.length).toBeGreaterThan(0);
    for (const match of matches) {
      expect(match.path).toBe("policies/refunds");
      expect(match.text).toContain("$200");
    }
    // Front matter is raw text too: one owner line per document IT owns.
    expect(grep("^owner: it$")).toHaveLength(
      listDocuments().filter((document) => document.owner === "it").length,
    );
  });

  it("searches every document without a path, case-insensitively, at most 100 lines", () => {
    const paths = new Set(grep("PAYDAY").map((match) => match.path));
    expect(paths.size).toBeGreaterThan(1);
    expect(grep(".")).toHaveLength(GREP_LIMIT);
  });

  it("refuses patterns that could take exponential time, or are too long", () => {
    for (const pattern of ["(a+)+$", "(\\w*\\s?)*x", "(x|y+){2,}"]) {
      expect(() => grep(pattern), pattern).toThrow("repeats a group");
    }
    expect(() => grep("a".repeat(101))).toThrow("at most 100 characters");
    // Ordinary patterns with groups and quantifiers still work.
    expect(grep("(refund|payday)s?").length).toBeGreaterThan(0);
    expect(grep("\\$\\d+").length).toBeGreaterThan(0);
  });

  it("says so for an invalid pattern or an unknown document", () => {
    expect(() => grep("(")).toThrow('"(" is not a valid regular expression.');
    expect(() => grep("x", "policies/nope")).toThrow(
      'There is no document "policies/nope".',
    );
  });
});
