import "server-only";

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

/**
 * The knowledge base: Markdown documents with YAML front matter in
 * `content/knowledge/<section>/<slug>.md`. The folder is the section, and the file name,
 * without `.md`, is the document's slug. This module is the only one that reads them,
 * and it validates every file: a file with missing or invalid front matter, or without a
 * `##` heading, throws, so a bad document fails the tests and the build.
 * `src/lib/policies.ts` is a view of the policies section.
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

/** The teams that own documents. */
export const OWNERS = [
  "finance",
  "people",
  "security",
  "legal",
  "operations",
  "it",
] as const;
export type Owner = (typeof OWNERS)[number];

export const OWNER_LABELS: Record<Owner, string> = {
  finance: "Finance",
  people: "People",
  security: "Security",
  legal: "Legal",
  operations: "Operations",
  it: "IT",
};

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

/** Reads and validates one section's documents, sorted by title. */
export function readSection(section: Section): KnowledgeDocument[] {
  // The directory is spelled out from fixed parts so the build traces exactly the
  // knowledge files into the server output, instead of the whole project.
  const folder = path.join(process.cwd(), "content", "knowledge", section);
  return parseSection(
    section,
    readdirSync(folder).map((name) => ({
      name,
      source: readFileSync(path.join(folder, name), "utf8"),
    })),
  );
}

/** Every document in the knowledge base, section by section in SECTIONS order. */
export function readKnowledge(): KnowledgeDocument[] {
  return SECTIONS.flatMap((section) => readSection(section));
}
