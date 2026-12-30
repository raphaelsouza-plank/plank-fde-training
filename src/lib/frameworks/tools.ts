import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import { customer } from "../customer.ts";
import type { Embedder } from "../embeddings.ts";
import type { Finding } from "../investigate.ts";
import {
  find,
  FIND_LIMIT,
  getDocument,
  MAX_QUERY_LENGTH,
  SECTIONS,
  SLUG_PATTERN,
  type KnowledgeDocument,
} from "../knowledge.ts";
import { tool, type Tool } from "../tool.ts";

/**
 * The research tools every agent framework gets, so a comparison of frameworks compares
 * the frameworks and not their tools: `search`, `read_url`, `save_finding` and
 * `write_report`, built with `tool()`. They work over the knowledge base only, where a
 * document's address is `knowledge://<section>/<slug>`; nothing here reaches the network.
 *
 * What a run finds and writes lands in its `Notebook`, which the framework reads back
 * when the run ends.
 */

/** Holds one run's findings, in the order saved, and its report once written. */
export class Notebook {
  findings: Finding[] = [];
  report: string | null = null;
}

/** Characters of each search result the search tool shows. */
const SEARCH_PREVIEW = 240;

const SCHEME = "knowledge://";
/** `knowledge://<section>/<slug>`, with one of the sections and a valid slug. */
const ADDRESS = new RegExp(
  `^${SCHEME}((?:${SECTIONS.join("|")})/${SLUG_PATTERN.source.slice(1, -1)})$`,
);

/**
 * read_url's one error for every address it can't read, malformed or missing: it never
 * repeats the address or tells the two apart.
 */
export const NO_DOCUMENT =
  "There is no document at that address. Read an address search gave, in the form knowledge://section/slug, such as knowledge://policies/refunds.";

/** The address of the document at `path` (`<section>/<slug>`): `knowledge://policies/refunds`. */
export function addressOf(path: string): string {
  return `${SCHEME}${path}`;
}

/** The document at a `knowledge://section/slug` address, or null for any other string. */
export function documentAt(address: string): KnowledgeDocument | null {
  const path = ADDRESS.exec(address.trim())?.[1];
  return path ? getDocument(path) : null;
}

/** The four research tools, writing into `notebook`. Without an embedder, search is by words. */
export function researchTools(
  notebook: Notebook,
  embedder: Embedder | null,
): Tool[] {
  const search = tool({
    name: "search",
    access: "viewer",
    description:
      `Searches ${customer.name}'s knowledge base for passages that answer a question. Call ` +
      `it first. Returns the ${FIND_LIMIT} best passages, each with its document's ` +
      "title, its heading, its address (knowledge://section/slug) and its first lines. " +
      "Then read the addresses that look right with read_url.",
    input: z.object({
      query: z
        .string()
        .trim()
        .min(1)
        .max(MAX_QUERY_LENGTH)
        .describe("The question or its key words, in plain language"),
    }),
    run: async ({ query }) => {
      const { results } = await find(query, embedder);
      if (results.length === 0) return "Nothing matched. Try other words.";
      return results
        .map((found, index) => {
          const preview = found.content
            .replace(/\s+/g, " ")
            .slice(0, SEARCH_PREVIEW);
          return `${index + 1}. ${found.title} > ${found.heading} (${addressOf(found.path)})\n   ${preview}`;
        })
        .join("\n");
    },
  });

  const readUrl = tool({
    name: "read_url",
    access: "viewer",
    description:
      "Reads a whole document by its address, as search shows it " +
      "(knowledge://section/slug). The document comes back with its title as the " +
      "heading: cite that title as the source of what you take from it.",
    input: z.object({
      url: z
        .string()
        .trim()
        .min(1)
        .describe("A knowledge://section/slug address from search"),
    }),
    run: ({ url }) => {
      const document = documentAt(url);
      if (!document) throw new Error(NO_DOCUMENT);
      return `# ${document.title}\n\n${document.body.trim()}`;
    },
  });

  const saveFinding = tool({
    name: "save_finding",
    access: "viewer",
    description:
      "Saves one fact that answers part of the question, in plain words, with the " +
      "title of the document it came from as its source. Call it once per fact, after " +
      "reading the document with read_url.",
    input: z.object({
      text: z.string().trim().min(1).max(1_000).describe("The fact"),
      source: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe("The document's title, as read_url shows it"),
    }),
    run: ({ text, source }) => {
      notebook.findings.push({ text, source });
      return `Saved finding ${notebook.findings.length}.`;
    },
  });

  const writeReport = tool({
    name: "write_report",
    access: "viewer",
    description:
      "Writes the report that answers the question, from your findings, naming each " +
      "document's title as the source of what it says. Call it once, last; calling it " +
      "again replaces the report.",
    input: z.object({
      report: z.string().trim().min(1).max(20_000).describe("The report"),
    }),
    run: ({ report }) => {
      notebook.report = report;
      return "Report saved.";
    },
  });

  return [search, readUrl, saveFinding, writeReport];
}
