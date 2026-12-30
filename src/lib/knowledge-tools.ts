import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm chat`.
import { customer } from "./customer.ts";
import { getEmbedder, type Embedder } from "./embeddings.ts";
import {
  chunksOf,
  find as findChunks,
  getDocument,
  grep as grepLines,
  listDocuments,
  SECTION_LABELS,
  SECTIONS,
  type Section,
} from "./knowledge.ts";
import { readPolicies, searchPolicies, type Policy } from "./policies.ts";
import { type Access } from "./sign-in.ts";
import { tool, type Tool } from "./tool.ts";

/**
 * The knowledge base tools, built with `tool()` so any agent can use them.
 *
 * `knowledgeTools(sections?)` gives the four that work over the whole knowledge base,
 * or only some sections: `find` (search), `ls` (list), `cat` (read) and `grep` (exact
 * text). Their descriptions tell the model the order, find first, then cat on the paths
 * that look right; nothing in the code enforces it. A path outside the allowed sections
 * gets the same "There is no document at" as a path that doesn't exist, so the tools
 * never reveal what is there.
 *
 * `searchKnowledgeBase` and `readPolicy` are the older pair over the policies only.
 */

/** The sections a customer may see, the customer's `readableSections`: the web chat's knowledge tools are scoped to these. */
export const customerSections: readonly Section[] = customer.readableSections;

/** Chunks `find` returns, and characters of each it shows. */
export const FIND_RESULTS = 10;
const FIND_PREVIEW = 240;
/**
 * Characters of a whole document `cat` returns at most: what it reads stays in the
 * conversation and is sent again on every later step, so a long document is cut with a
 * note to read one heading instead.
 */
export const CAT_LIMIT = 6_000;
/** Lines `grep` shows at most, and characters of each. */
export const GREP_RESULTS = 30;
const GREP_LINE = 200;

/** The error for any path the tools can't show: missing, or outside the sections. */
function noDocument(path: string): Error {
  return new Error(
    `There is no document at "${path}". Use ls to see what exists, or find to search.`,
  );
}

/** Splits `section/slug#Heading` into the document path and the heading, if any. */
function splitPath(path: string): { document: string; heading?: string } {
  const [document, ...rest] = path
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .split("#");
  const heading = rest.join("#").trim();
  return {
    document: document!.replace(/\.md$/, ""),
    heading: heading || undefined,
  };
}

/**
 * The knowledge tools over `sections` (every section by default): find, ls, cat and
 * grep. `embedder` defaults to the environment's (voyage-3.5 with VOYAGE_API_KEY);
 * without one, find searches by words.
 */
export function knowledgeTools(
  sections: readonly Section[] = SECTIONS,
  embedder: Embedder | null = getEmbedder(),
  /** Characters of a whole document cat returns; CAT_LIMIT unless a test sets less. */
  catLimit: number = CAT_LIMIT,
): Tool[] {
  // Open to anyone when every section is one the customer lets the public read.
  const access: Access = sections.every((section) =>
    customerSections.includes(section),
  )
    ? "public"
    : "viewer";
  const allowed = new Set<Section>(sections);
  const visible = (section: string): section is Section =>
    allowed.has(section as Section);
  /** The document at `path` if it exists and is in the allowed sections. */
  const documentAt = (path: string) => {
    const document = getDocument(path);
    if (!document || !visible(document.section)) throw noDocument(path);
    return document;
  };

  const find = tool({
    name: "find",
    access,
    description:
      "Searches the knowledge base for passages that answer a question. Call it first " +
      `for any question about ${customer.name}: policies, how-tos, IT, pay and benefits, ` +
      `common questions. Returns the ${FIND_RESULTS} best passages, each with its path ` +
      "(section/document#heading), a score and its first lines. Then read the paths " +
      "that look right in full with cat before you answer.",
    input: z.object({
      query: z
        .string()
        .trim()
        .min(1)
        .describe("The question or its key words, in plain language"),
    }),
    run: async ({ query }) => {
      const result = await findChunks(
        query,
        embedder,
        [...allowed],
        FIND_RESULTS,
      );
      const how = result.mode === "meaning" ? "by meaning" : "by words";
      const lines = [`Searched ${how}.${result.note ? ` ${result.note}` : ""}`];
      if (result.results.length === 0) {
        lines.push("Nothing matched. Try other words, or ls to browse.");
      }
      for (const [index, found] of result.results.entries()) {
        const preview = found.content
          .replace(/\s+/g, " ")
          .slice(0, FIND_PREVIEW);
        lines.push(
          `${index + 1}. ${found.path}#${found.heading} (score ${Number(found.score.toFixed(3))})\n   ${preview}`,
        );
      }
      return lines.join("\n");
    },
  });

  const ls = tool({
    name: "ls",
    access,
    description:
      "Lists the knowledge base: with no path, its sections; with a section (e.g. faq), " +
      "that section's documents; with a document path (e.g. faq/when-is-payday), its " +
      "headings. Call it to browse when find didn't turn up what you need.",
    input: z.object({
      path: z
        .string()
        .trim()
        .default("")
        .describe(
          "Empty for the sections, a section, or a section/document path",
        ),
    }),
    run: ({ path }) => {
      const wanted = splitPath(path).document;
      const documents = listDocuments().filter((document) =>
        visible(document.section),
      );
      if (!wanted) {
        return SECTIONS.filter(visible)
          .map((section) => {
            const count = documents.filter(
              (document) => document.section === section,
            ).length;
            return `${section}/ (${SECTION_LABELS[section]}, ${count} documents)`;
          })
          .join("\n");
      }
      if (!wanted.includes("/")) {
        if (!visible(wanted)) throw noDocument(wanted);
        return documents
          .filter((document) => document.section === wanted)
          .map((document) => `${wanted}/${document.slug}: ${document.title}`)
          .join("\n");
      }
      const document = documentAt(wanted);
      return [
        `${wanted}: ${document.title}`,
        ...chunksOf(document).map((chunk) => `  #${chunk.heading}`),
      ].join("\n");
    },
  });

  const cat = tool({
    name: "cat",
    access,
    description:
      "Reads the knowledge base: a whole document by its path (e.g. policies/refunds), " +
      "or one heading's text with path#heading, as find and ls show them. Call it on the " +
      "paths find returned that look right, and answer from what it says.",
    input: z.object({
      path: z
        .string()
        .trim()
        .min(1)
        .describe("section/document, or section/document#heading"),
    }),
    run: ({ path }) => {
      const { document: documentPath, heading } = splitPath(path);
      const document = documentAt(documentPath);
      const header = `${documentPath}: ${document.title} (owner ${document.owner}, updated ${document.updated})`;
      if (!heading) {
        const whole = `${header}\n\n${document.body}`;
        if (whole.length <= catLimit) return whole;
        return (
          `${whole.slice(0, catLimit)}\n\n[Cut at ${catLimit.toLocaleString("en-US")} ` +
          `characters. Read one part with cat ${documentPath}#<heading>; its headings: ` +
          `${chunksOf(document)
            .map((piece) => piece.heading)
            .join("; ")}]`
        );
      }
      const chunk = chunksOf(document).find(
        (piece) => piece.heading.toLowerCase() === heading.toLowerCase(),
      );
      if (!chunk) {
        throw new Error(
          `There is no heading "${heading}" in ${documentPath}. Its headings: ` +
            chunksOf(document)
              .map((piece) => piece.heading)
              .join("; "),
        );
      }
      return `${header}\n\n## ${chunk.heading}\n\n${chunk.content}`;
    },
  });

  const grep = tool({
    name: "grep",
    access,
    description:
      "Finds the exact lines that match a pattern (a regular expression, case-insensitive) " +
      "in the knowledge base, or in one document, with each line's path and heading. Call " +
      "it for an exact amount, name or phrase; for a question, call find instead. " +
      `It shows at most ${GREP_RESULTS} lines.`,
    input: z.object({
      pattern: z
        .string()
        .min(1)
        .describe("A regular expression, e.g. \\$200 or payday"),
      path: z
        .string()
        .trim()
        .optional()
        .describe("A section/document path to search only that document"),
    }),
    run: ({ pattern, path: given }) => {
      const path = given ? splitPath(given).document : undefined;
      let matches;
      try {
        matches = grepLines(pattern, path || undefined, [...allowed]);
      } catch (error) {
        // An unknown or hidden document reads the same as any wrong path.
        if (path && /There is no document/.test((error as Error).message)) {
          throw noDocument(path);
        }
        throw error;
      }
      if (matches.length === 0) return "No line matches.";
      const shown = matches
        .slice(0, GREP_RESULTS)
        .map(
          (match) =>
            `${match.path}#${match.heading} (line ${match.line}): ${match.text.trim().slice(0, GREP_LINE)}`,
        );
      if (matches.length > GREP_RESULTS) {
        shown.push(
          `…and ${matches.length - GREP_RESULTS}${matches.length >= 100 ? " or more" : ""} more lines. Narrow the pattern or give a path.`,
        );
      }
      return shown.join("\n");
    },
  });

  return [find, ls, cat, grep];
}

/** Policies and lines search_knowledge_base shows at most, to keep results short. */
export const MAX_POLICIES = 5;
export const MAX_LINES = 10;

/** search_knowledge_base: the policies that mention a question's words, best first. */
export function searchKnowledgeBase(policies: Policy[] = readPolicies()) {
  return tool({
    name: "search_knowledge_base",
    access: "public",
    description:
      `Searches ${customer.name}'s policies for a question's words. Returns the matching ` +
      "policies, best match first, with their slug and the lines that matched. Call " +
      "it first, before reading any policy.",
    input: z.object({
      query: z.string().trim().min(1).describe("The words to search for"),
    }),
    run: ({ query }) => {
      const matches = searchPolicies(query, policies).slice(0, MAX_POLICIES);
      if (matches.length === 0) {
        return "No policy mentions those words. Try other words.";
      }
      return matches
        .map((match) =>
          [
            `${match.slug}: ${match.title} (score ${match.score})`,
            ...match.lines.slice(0, MAX_LINES).map((line) => `  ${line}`),
          ].join("\n"),
        )
        .join("\n\n");
    },
  });
}

/**
 * read_policy: one policy in full, by its slug. An unknown slug throws, which the tool
 * loop hands the model as an error result, naming the tool to find a real slug with.
 */
export function readPolicy(policies: Policy[] = readPolicies()) {
  return tool({
    name: "read_policy",
    access: "public",
    description:
      "Reads one company policy in full, by its slug from search_knowledge_base " +
      "(e.g. travel).",
    input: z.object({
      slug: z.string().trim().min(1).describe("The policy's slug"),
    }),
    run: ({ slug }) => {
      const policy = policies.find((entry) => entry.slug === slug);
      if (!policy) {
        throw new Error(
          `There is no policy "${slug}". Use a slug from search_knowledge_base.`,
        );
      }
      return `# ${policy.title}\n\n${policy.body}`;
    },
  });
}
