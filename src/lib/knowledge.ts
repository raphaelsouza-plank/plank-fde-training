import "server-only";

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { createHash } from "node:crypto";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm chat`
// and `pnpm knowledge:index`.
import { customer } from "./customer.ts";
import { query } from "./db.ts";
import { EMBEDDING_DIMENSIONS, type Embedder } from "./embeddings.ts";

/**
 * The knowledge base: Markdown documents with YAML front matter in
 * `content/knowledge/<section>/<slug>.md`. The folder is the section, and the file name,
 * without `.md`, is the document's slug. This module is the only one that reads them,
 * and it validates every file: a file with missing or invalid front matter, or without a
 * `##` heading, throws, so a bad document fails the tests and the build.
 * `src/lib/policies.ts` is a view of the policies section.
 *
 * Search: each document is cut into chunks, one per `##` heading (plus its opening
 * paragraph), and `indexKnowledge` stores them in the `chunks` table with a tsvector for
 * word search and, given an embedder, a `vector(1024)` embedding. `find` searches by
 * meaning when the chunks carry embeddings and by words otherwise; `grep` searches the
 * raw text.
 */

/** The sections, in the order they are listed. */
export const SECTIONS = ["policies", "manuals", "it", "faq", "people"] as const;
export type Section = (typeof SECTIONS)[number];

export const SECTION_LABELS: Record<Section, string> = {
  policies: "Policies",
  manuals: "Manuals",
  it: "IT",
  faq: "FAQ",
  people: "People",
};

/** Lowercase words joined by single hyphens, e.g. "remote-work". */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The teams that own documents: the customer's `owners` (`content/customer.json`). */
export const OWNERS = customer.owners.map((owner) => owner.id) as [
  string,
  ...string[],
];
/** An owner id from the customer's configuration, checked by `z.enum(OWNERS)`. */
export type Owner = string;

export const OWNER_LABELS: Record<Owner, string> = Object.fromEntries(
  customer.owners.map((owner) => [owner.id, owner.label]),
);

/**
 * The front matter every document opens with. Unknown keys are rejected. `summary` is
 * optional here; the policies section requires it, since /policies lists it.
 */
export const DocumentFrontMatterSchema = z.strictObject({
  title: z.string().trim().min(1, "title is required."),
  summary: z.string().trim().min(1, "summary can't be empty.").optional(),
  owner: z.enum(OWNERS),
  // A calendar date as YYYY-MM-DD. YAML would turn an unquoted date into a Date at
  // midnight UTC, so the reader keeps it as text (see parseDocument).
  updated: z.iso.date("updated must be a date as YYYY-MM-DD."),
});

/** A `##` heading on a line of its own. */
const SECTION_HEADING = /^## \S/m;

export const DocumentSchema = DocumentFrontMatterSchema.extend({
  section: z.enum(SECTIONS),
  slug: z.string().regex(SLUG_PATTERN, "slug must be kebab-case."),
  body: z.string().trim().min(1, "body is required."),
});

export type KnowledgeDocument = z.infer<typeof DocumentSchema>;

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/**
 * Splits a file into its YAML front matter, parsed, and its Markdown body. Throws an
 * Error starting with `label` when there is no front matter or its YAML is invalid.
 */
export function splitFrontMatter(
  source: string,
  label: string,
): { frontMatter: Record<string, unknown>; body: string } {
  const match = FRONT_MATTER.exec(source);
  if (!match) {
    throw new Error(`${label} must start with front matter between --- lines.`);
  }
  const [, yaml, body] = match;
  let frontMatter: unknown;
  try {
    // The core schema reads dates as plain strings instead of Date objects.
    frontMatter = parseYaml(yaml!, { schema: "core" });
  } catch (error) {
    throw new Error(`${label} has invalid YAML front matter.`, {
      cause: error,
    });
  }
  return {
    frontMatter:
      typeof frontMatter === "object" && frontMatter !== null
        ? (frontMatter as Record<string, unknown>)
        : {},
    body: body!,
  };
}

/** Every problem in a failed parse, as `field: message`, joined by "; ". */
export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`)
    .join("; ");
}

/**
 * Splits one document into front matter and Markdown body, and validates both. Throws
 * an Error naming the document and every problem when it is invalid.
 */
export function parseDocument(
  section: Section,
  slug: string,
  source: string,
  /** How errors name the file; `Document "<section>/<slug>"` by default. */
  label = `Document "${section}/${slug}"`,
): KnowledgeDocument {
  const { frontMatter, body } = splitFrontMatter(source, label);
  const result = DocumentSchema.safeParse({
    ...frontMatter,
    section,
    slug,
    body,
  });
  if (!result.success) {
    throw new Error(`${label} is invalid: ${describeIssues(result.error)}`);
  }
  return result.data;
}

/** A document file as read from disk: its name, such as "travel.md", and its text. */
export type DocumentFile = { name: string; source: string };

/** Markdown files in a section's folder that are not documents: notes for Claude Code. */
const NOT_DOCUMENTS = new Set(["CLAUDE.md"]);

/**
 * Validates every `.md` file of one section except those in NOT_DOCUMENTS, and returns
 * the documents sorted by title. A file in the knowledge base also needs at least one
 * `##` heading, since search returns headings.
 */
export function parseSection(
  section: Section,
  files: DocumentFile[],
): KnowledgeDocument[] {
  return files
    .filter(({ name }) => name.endsWith(".md") && !NOT_DOCUMENTS.has(name))
    .map(({ name, source }) => {
      const slug = name.slice(0, -".md".length);
      const document = parseDocument(section, slug, source);
      if (!SECTION_HEADING.test(document.body)) {
        throw new Error(
          `Document "${section}/${slug}" is invalid: body needs at least one ## heading.`,
        );
      }
      return document;
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** One section's files as they are on disk, CLAUDE.md included. */
function sectionFiles(section: Section): DocumentFile[] {
  return sectionSnapshot(section).files;
}

/** Each file's text as last read, with its modification time. */
const fileCache = new Map<string, { mtimeMs: number; source: string }>();
/** Each section's parsed documents, with the file times they were parsed from. */
const sectionCache = new Map<
  Section,
  { signature: string; documents: KnowledgeDocument[] }
>();

/**
 * One section's files, read once per process: a file is read again only when its
 * modification time changes, so an edit shows up on the next call, in `pnpm dev` too.
 * `signature` changes whenever any file of the section does.
 */
function sectionSnapshot(section: Section): {
  files: DocumentFile[];
  signature: string;
} {
  // The directory is spelled out from fixed parts so the build traces exactly the
  // knowledge files into the server output, instead of the whole project.
  const folder = path.join(process.cwd(), "content", "knowledge", section);
  const files: DocumentFile[] = [];
  const times: string[] = [];
  for (const name of readdirSync(folder).sort()) {
    const file = path.join(folder, name);
    const { mtimeMs } = statSync(file);
    let cached = fileCache.get(file);
    if (cached?.mtimeMs !== mtimeMs) {
      cached = { mtimeMs, source: readFileSync(file, "utf8") };
      fileCache.set(file, cached);
    }
    files.push({ name, source: cached.source });
    times.push(`${name}:${mtimeMs}`);
  }
  return { files, signature: times.join("|") };
}

/**
 * Reads and validates one section's documents, sorted by title. They are parsed again
 * only when a file of the section changed.
 */
export function readSection(section: Section): KnowledgeDocument[] {
  const { files, signature } = sectionSnapshot(section);
  const cached = sectionCache.get(section);
  if (cached?.signature === signature) return [...cached.documents];
  const documents = parseSection(section, files);
  sectionCache.set(section, { signature, documents });
  return [...documents];
}

/** Every document in the knowledge base, section by section in SECTIONS order. */
export function readKnowledge(): KnowledgeDocument[] {
  return SECTIONS.flatMap((section) => readSection(section));
}

/** A document's path: `<section>/<slug>`, such as `policies/refunds`. */
export function pathOf(document: Pick<KnowledgeDocument, "section" | "slug">) {
  return `${document.section}/${document.slug}`;
}

/** Every document, section by section, each sorted by title. */
export function listDocuments(): KnowledgeDocument[] {
  return readKnowledge();
}

/**
 * The document at `path` (`<section>/<slug>`, with or without `.md`), or null. The path
 * is matched against the documents that exist, never joined into a file path, so any
 * string is safe to pass.
 */
export function getDocument(path: string): KnowledgeDocument | null {
  const wanted = path.trim().replace(/\.md$/, "");
  return (
    listDocuments().find((document) => pathOf(document) === wanted) ?? null
  );
}

/** One searchable piece of a document: the text under one `##` heading. */
export type Chunk = {
  /** `<path>#<position>`, unique in the index. */
  id: string;
  path: string;
  section: Section;
  title: string;
  /** The `##` heading, or the document's title for its opening paragraph. */
  heading: string;
  /** Where it comes in its document, from 0. */
  position: number;
  /** The heading's text, without the heading line. */
  content: string;
};

/**
 * Cuts a document into chunks: its opening paragraph, if any, under its title, then one
 * chunk per `##` heading, with any `###` subsections inside it. Headings stand on their
 * own (see `content/knowledge/AGENTS.md`), so each chunk reads well alone.
 */
export function chunksOf(document: KnowledgeDocument): Chunk[] {
  const path = pathOf(document);
  const pieces: { heading: string; lines: string[] }[] = [
    { heading: document.title, lines: [] },
  ];
  let fenced = false;
  for (const line of document.body.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = !fenced && /^## (.+)$/.exec(line);
    if (heading) pieces.push({ heading: heading[1]!.trim(), lines: [] });
    else pieces.at(-1)!.lines.push(line);
  }
  return pieces
    .map((piece) => ({ ...piece, content: piece.lines.join("\n").trim() }))
    .filter((piece) => piece.content)
    .map((piece, position) => ({
      id: `${path}#${position}`,
      path,
      section: document.section,
      title: document.title,
      heading: piece.heading,
      position,
      content: piece.content,
    }));
}

/**
 * The chunks table. Its statements run once per process, before the first index or
 * search, rather than with the app's schema, so the rest of the app works on a Postgres
 * server without pgvector. `embedding` is `vector(1024)`, voyage-3.5's size: a model
 * of another size needs a column of that size (EMBEDDING_DIMENSIONS).
 */
export const CHUNKS_SCHEMA: readonly string[] = [
  `CREATE EXTENSION IF NOT EXISTS vector`,
  `CREATE TABLE IF NOT EXISTS chunks (
    id text PRIMARY KEY,
    path text NOT NULL,
    section text NOT NULL,
    title text NOT NULL,
    heading text NOT NULL,
    position integer NOT NULL,
    content text NOT NULL,
    document_hash text NOT NULL,
    tsv tsvector GENERATED ALWAYS AS (
      to_tsvector('english', title || ' ' || heading || ' ' || content)
    ) STORED,
    embedding vector(${EMBEDDING_DIMENSIONS})
  )`,
  `CREATE INDEX IF NOT EXISTS chunks_path_idx ON chunks (path)`,
  `CREATE INDEX IF NOT EXISTS chunks_section_idx ON chunks (section)`,
  `CREATE INDEX IF NOT EXISTS chunks_tsv_idx ON chunks USING gin (tsv)`,
];

let chunksTable: Promise<void> | undefined;

/** Creates the chunks table if it isn't there, once per process. */
function ensureChunksTable(): Promise<void> {
  chunksTable ??= (async () => {
    for (const statement of CHUNKS_SCHEMA) await query(statement);
  })();
  // A failed attempt (no pgvector on the server) is tried again on the next call.
  chunksTable.catch(() => (chunksTable = undefined));
  return chunksTable;
}

/** A vector as pgvector's text form, `[0.1,0.2,…]`. */
function vectorText(values: number[]): string {
  return `[${values.join(",")}]`;
}

/** What `indexKnowledge` did. */
export type IndexReport = {
  documents: number;
  chunks: number;
  /** Documents whose chunks were written: new, edited, or embedded this time. */
  written: number;
  /** Documents left as they were: unchanged, and embedded if an embedder was given. */
  unchanged: number;
  /** Documents no longer in the knowledge base, whose chunks were removed. */
  removed: number;
  /** The embedding model, or null when the index has words only. */
  embeddings: string | null;
};

/**
 * Indexes every document's chunks. It is idempotent per document path: a document
 * whose text changed (or, with an embedder, that has no embeddings yet) has its chunks
 * replaced, an unchanged one is left as it is, and a removed one's chunks are deleted.
 * With an embedder, each written chunk also stores its embedding.
 */
export function indexKnowledge(
  embedder?: Embedder | null,
): Promise<IndexReport> {
  // One build at a time in this process: a second one waits, then finds the documents
  // the first wrote unchanged.
  const run = indexing.then(() => buildIndex(embedder));
  indexing = run.catch(() => {});
  return run;
}

/** The build in progress, or a resolved promise; builds queue behind it. */
let indexing: Promise<unknown> = Promise.resolve();

async function buildIndex(embedder?: Embedder | null): Promise<IndexReport> {
  if (embedder && embedder.dimensions !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `${embedder.model} makes ${embedder.dimensions}-dimension embeddings, but the ` +
        `chunks table stores vector(${EMBEDDING_DIMENSIONS}); it needs a column of that size.`,
    );
  }
  await ensureChunksTable();
  const documents = listDocuments();
  const stored = new Map(
    (
      await query<{ path: string; hash: string | null; embedded: boolean }>(
        // A document's chunks all carry one hash unless a run was cut off: then the
        // hash is null, and the document is written again.
        `SELECT path,
                CASE WHEN count(DISTINCT document_hash) = 1 THEN min(document_hash) END AS hash,
                bool_and(embedding IS NOT NULL) AS embedded
         FROM chunks GROUP BY path`,
      )
    ).map((row) => [row.path, row]),
  );

  // First, which documents need writing: new, edited, or (with an embedder) not yet
  // embedded. The rest are left as they are.
  let chunks = 0;
  const changed: { path: string; hash: string; pieces: Chunk[] }[] = [];
  for (const document of documents) {
    const path = pathOf(document);
    const hash = createHash("sha256")
      .update(JSON.stringify(document))
      .digest("hex");
    const pieces = chunksOf(document);
    chunks += pieces.length;
    const before = stored.get(path);
    stored.delete(path);
    if (before?.hash === hash && (!embedder || before.embedded)) continue;
    changed.push({ path, hash, pieces });
  }

  // Then every changed chunk is embedded together, so the embedder fills its batches.
  const vectors = embedder
    ? await embedder.embed(
        changed.flatMap(({ pieces }) =>
          pieces.map(
            (chunk) => `${chunk.title}\n${chunk.heading}\n${chunk.content}`,
          ),
        ),
        "document",
      )
    : null;

  let next = 0;
  for (const { path, hash, pieces } of changed) {
    if (pieces.length === 0) {
      await query(`DELETE FROM chunks WHERE path = $1`, [path]);
      continue;
    }
    const embeddings = pieces.map(() =>
      vectors ? vectorText(vectors[next++]!) : null,
    );
    // One statement writes the document's chunks, replacing rows with the same id, so
    // a search never sees the document without chunks and a failure writes nothing.
    // Then its chunks that no longer exist are removed. A run cut off between the two
    // leaves rows with another hash, so the next run writes the document again.
    await query(
      `INSERT INTO chunks
         (id, path, section, title, heading, position, content, document_hash, embedding)
       SELECT t.id, $2, $3, $4, t.heading, t.position, t.content, $5, t.embedding::vector
       FROM unnest($1::text[], $6::text[], $7::int[], $8::text[], $9::text[])
         AS t(id, heading, position, content, embedding)
       ON CONFLICT (id) DO UPDATE SET
         path = EXCLUDED.path,
         section = EXCLUDED.section,
         title = EXCLUDED.title,
         heading = EXCLUDED.heading,
         position = EXCLUDED.position,
         content = EXCLUDED.content,
         document_hash = EXCLUDED.document_hash,
         embedding = EXCLUDED.embedding`,
      [
        pieces.map((chunk) => chunk.id),
        path,
        pieces[0]!.section,
        pieces[0]!.title,
        hash,
        pieces.map((chunk) => chunk.heading),
        pieces.map((chunk) => chunk.position),
        pieces.map((chunk) => chunk.content),
        embeddings,
      ],
    );
    await query(
      `DELETE FROM chunks WHERE path = $1 AND NOT (id = ANY($2::text[]))`,
      [path, pieces.map((chunk) => chunk.id)],
    );
  }
  const written = changed.length;
  // What is left in `stored` is no longer in the knowledge base.
  for (const path of stored.keys()) {
    await query(`DELETE FROM chunks WHERE path = $1`, [path]);
  }
  return {
    documents: documents.length,
    chunks,
    written,
    unchanged: documents.length - written,
    removed: stored.size,
    embeddings: embedder ? embedder.model : null,
  };
}

/** One chunk `find` returned, best first. */
export type Found = Omit<Chunk, "id"> & {
  /** Cosine similarity (meaning) or the number of question words matched (words). */
  score: number;
};

/** What `find` found, and how. */
export type FindResult = {
  /** `meaning`: cosine search over embeddings; `words`: a Postgres word query. */
  mode: "meaning" | "words";
  results: Found[];
  /** Why the mode is words when an embedder was given, or other notes on the search. */
  note?: string;
};

/** Chunks `find` returns at most. */
export const FIND_LIMIT = 5;

/** Characters of the question `find` embeds at most, so a long one can't run up cost. */
export const MAX_QUERY_LENGTH = 500;

/** The question's words for a word query: letters and digits, 2 characters or more. */
function wordsOf(question: string): string[] {
  return [
    ...new Set(
      (question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(
        (word) => word.length >= 2,
      ),
    ),
  ];
}

type ChunkRow = {
  path: string;
  section: Section;
  title: string;
  heading: string;
  position: number;
  content: string;
  score: number | string;
};

function toFound(row: ChunkRow): Found {
  const { path, section, title, heading, position, content, score } = row;
  return {
    path,
    section,
    title,
    heading,
    position,
    content,
    score: Number(score),
  };
}

/**
 * The chunks that best answer `query`, from `sections` only (every section by default).
 * The index is built on the first search that finds the chunks table empty. With an
 * embedder and chunks that carry embeddings, it searches by meaning (cosine
 * similarity); otherwise by words: a Postgres word query that matches any of the
 * question's words, ranked by how many of them match. The result says which mode ran.
 */
export async function find(
  queryText: string,
  embedder: Embedder | null | undefined,
  sections: readonly Section[] = SECTIONS,
  /** Chunks to return at most. */
  limit: number = FIND_LIMIT,
): Promise<FindResult> {
  await ensureChunksTable();
  // A build in progress finishes first, so the search never sees a partial index.
  await indexing;
  const allowed = [...sections];
  // One query tells whether the index is empty and whether the allowed sections
  // carry embeddings.
  const state = async () =>
    (
      await query<{ count: number; embedded: boolean | null }>(
        `SELECT count(*)::int AS count,
                bool_or(embedding IS NOT NULL AND section = ANY($1::text[])) AS embedded
         FROM chunks`,
        [allowed],
      )
    )[0] ?? { count: 0, embedded: false };
  let index = await state();
  // Searches that find the table empty at once queue their builds: the first writes
  // the chunks, the others find every document unchanged.
  if (Number(index.count) === 0) {
    await indexKnowledge(embedder);
    index = await state();
  }

  let note: string | undefined;
  if (embedder && index.embedded && queryText.trim()) {
    try {
      const [vector] = await embedder.embed(
        [queryText.trim().slice(0, MAX_QUERY_LENGTH)],
        "query",
      );
      const rows = await query<ChunkRow>(
        `SELECT path, section, title, heading, position, content,
                1 - (embedding <=> $1::vector) AS score
         FROM chunks
         WHERE embedding IS NOT NULL AND section = ANY($2::text[])
         ORDER BY embedding <=> $1::vector
         LIMIT $3`,
        [vectorText(vector!), allowed, limit],
      );
      return { mode: "meaning", results: rows.map(toFound) };
    } catch (error) {
      // The words still work: search by them, and say why.
      note = `Embedding the question failed (${(error as Error).message}), so this searched by words.`;
    }
  } else if (embedder && !index.embedded) {
    note =
      "The index has no embeddings yet, so this searched by words. Run pnpm knowledge:index with VOYAGE_API_KEY set to search by meaning.";
  }

  const words = wordsOf(queryText);
  if (words.length === 0) return { mode: "words", results: [], note };
  // Each word becomes its own query, so the score counts how many of them match.
  const rows = await query<ChunkRow>(
    `SELECT path, section, title, heading, position, content, matched AS score
     FROM (
       SELECT c.*,
              (SELECT count(*) FROM unnest($1::text[]) AS w(word)
               WHERE c.tsv @@ plainto_tsquery('english', w.word))::int AS matched
       FROM chunks c
       WHERE section = ANY($2::text[])
     ) ranked
     WHERE matched > 0
     ORDER BY matched DESC, ts_rank(tsv, to_tsquery('english', $3)) DESC, path, position
     LIMIT $4`,
    [words, allowed, words.map((word) => `'${word}'`).join(" | "), limit],
  );
  return { mode: "words", results: rows.map(toFound), note };
}

/** One line `grep` matched. */
export type GrepMatch = {
  path: string;
  line: number;
  /** The `##` heading the line is under, or the document's title above the first one. */
  heading: string;
  text: string;
};

/** Lines `grep` returns at most. */
export const GREP_LIMIT = 100;

/** Characters a `grep` pattern may have, and of each line it tests. */
export const MAX_PATTERN_LENGTH = 100;
const MAX_LINE_LENGTH = 500;

/**
 * A group with a quantifier inside that is itself quantified, such as `(a+)+` or
 * `(\w*\s?)*`: the shape that makes a backtracking engine take exponential time.
 */
const NESTED_QUANTIFIER =
  /\((?:[^()\\]|\\.)*[+*}?](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d)/;

/**
 * The lines of the documents' raw text, front matter included, that match `pattern`, a
 * regular expression, case-insensitively. With `path` (`<section>/<slug>`), only that
 * document. Throws for an invalid pattern or a path that isn't a document. A pattern a
 * caller or a model writes runs on Node's backtracking engine, so it is kept safe:
 * at most MAX_PATTERN_LENGTH characters, no nested quantifiers, and each line tested is
 * cut at 500 characters. With `sections`, only documents in those sections: a `path`
 * outside them is "no document", like a path that doesn't exist.
 */
export function grep(
  pattern: string,
  path?: string,
  sections: readonly Section[] = SECTIONS,
): GrepMatch[] {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    throw new Error(
      `A pattern can be at most ${MAX_PATTERN_LENGTH} characters.`,
    );
  }
  if (NESTED_QUANTIFIER.test(pattern)) {
    throw new Error(
      `"${pattern}" repeats a group that already repeats, which can take too long. Simplify it.`,
    );
  }
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, "i");
  } catch {
    throw new Error(`"${pattern}" is not a valid regular expression.`);
  }
  const wanted = path?.trim().replace(/\.md$/, "");
  const files = sections.flatMap((section) =>
    sectionFiles(section)
      .filter(({ name }) => name.endsWith(".md") && !NOT_DOCUMENTS.has(name))
      .map(({ name, source }) => ({
        path: `${section}/${name.slice(0, -".md".length)}`,
        source,
      })),
  );
  const searched = wanted
    ? files.filter((file) => file.path === wanted)
    : files;
  if (wanted && searched.length === 0) {
    throw new Error(`There is no document "${wanted}".`);
  }
  const matches: GrepMatch[] = [];
  for (const file of searched.sort((a, b) => a.path.localeCompare(b.path))) {
    const title =
      /^title:\s*(.+)$/m.exec(file.source)?.[1]?.trim() ?? file.path;
    let heading = title;
    let fenced = false;
    for (const [index, text] of file.source.split("\n").entries()) {
      if (/^\s*(```|~~~)/.test(text)) fenced = !fenced;
      const opens = !fenced && /^## (.+)$/.exec(text);
      if (opens) heading = opens[1]!.trim();
      if (!regex.test(text.slice(0, MAX_LINE_LENGTH))) continue;
      matches.push({ path: file.path, line: index + 1, heading, text });
      if (matches.length === GREP_LIMIT) return matches;
    }
  }
  return matches;
}
