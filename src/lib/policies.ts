import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm chat`.
import { customer } from "./customer.ts";
import {
  describeIssues,
  DocumentFrontMatterSchema,
  readSection,
  SLUG_PATTERN,
  splitFrontMatter,
} from "./knowledge.ts";

/**
 * Company policies: a thin view of the knowledge base's policies section,
 * `content/knowledge/policies/`. The file name, without `.md`, is the policy's slug and
 * its address at /policies/<slug>. Policies are documents with one more required field,
 * `summary`, which /policies lists. Reading and validating live in `src/lib/knowledge.ts`.
 */

export { SLUG_PATTERN };

/**
 * The teams that own policies: the document owners the customer says what to ask about
 * (`answers`), the same ones the system prompt names.
 */
const policyOwners = customer.owners.filter((owner) => owner.answers);
export const POLICY_OWNERS = policyOwners.map((owner) => owner.id) as [
  string,
  ...string[],
];
export type PolicyOwner = string;

export const POLICY_OWNER_LABELS: Record<PolicyOwner, string> =
  Object.fromEntries(policyOwners.map((owner) => [owner.id, owner.label]));

/** A policy's front matter: a document's, with `summary` required and a policy owner. */
export const PolicyFrontMatterSchema = DocumentFrontMatterSchema.extend({
  summary: z.string().trim().min(1, "summary is required."),
  owner: z.enum(POLICY_OWNERS),
});

export const PolicySchema = PolicyFrontMatterSchema.extend({
  slug: z.string().regex(SLUG_PATTERN, "slug must be kebab-case."),
  body: z.string().trim().min(1, "body is required."),
});

export type PolicyFrontMatter = z.infer<typeof PolicyFrontMatterSchema>;
export type Policy = z.infer<typeof PolicySchema>;
/** A policy without its body, for lists. */
export type PolicySummary = Omit<Policy, "body">;

/** Front matter and body as a policy, checked against PolicySchema. */
function toPolicy(fields: Record<string, unknown>, label: string): Policy {
  const result = PolicySchema.safeParse(fields);
  if (!result.success) {
    throw new Error(`${label} is invalid: ${describeIssues(result.error)}`);
  }
  return result.data;
}

/**
 * One policy file: front matter with a summary and a policy owner, and a body. Throws
 * an Error naming the slug and every problem when the file is invalid.
 */
export function parsePolicy(slug: string, source: string): Policy {
  const label = `Policy "${slug}"`;
  const { frontMatter, body } = splitFrontMatter(source, label);
  return toPolicy({ ...frontMatter, slug, body }, label);
}

/** A policy file as read from disk: its name, such as "travel.md", and its text. */
export type PolicyFile = { name: string; source: string };

/**
 * Validates every `.md` file except CLAUDE.md and returns the policies sorted by title.
 * Any other `.md` file must be a valid policy.
 */
export function parsePolicies(files: PolicyFile[]): Policy[] {
  return files
    .filter(({ name }) => name.endsWith(".md") && name !== "CLAUDE.md")
    .map(({ name, source }) =>
      parsePolicy(name.slice(0, -".md".length), source),
    )
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Every policy in the knowledge base's policies section, sorted by title. */
export function readPolicies(): Policy[] {
  return readSection("policies").map(
    ({ title, summary, owner, updated, slug, body }) =>
      toPolicy(
        { title, summary, owner, updated, slug, body },
        `Policy "${slug}"`,
      ),
  );
}

/** Every policy without its body, sorted by title. */
export function listPolicies(): PolicySummary[] {
  return readPolicies().map(({ slug, title, summary, owner, updated }) => ({
    slug,
    title,
    summary,
    owner,
    updated,
  }));
}

/**
 * The policy with this slug, or null if there is none. The slug is matched against
 * the files that exist, never joined into a path, so any string is safe to pass.
 */
export function getPolicy(slug: string): Policy | null {
  return readPolicies().find((policy) => policy.slug === slug) ?? null;
}

/** A policy that mentions a question's words, with the lines that matched. */
export type PolicyMatch = {
  slug: string;
  title: string;
  /** Matching lines count once each, and each question word in the title three times. */
  score: number;
  /** The body's lines that hold a question word, in order, trimmed. */
  lines: string[];
};

/** Weight of a question word found in a policy's title. */
const TITLE_WEIGHT = 3;

/**
 * Words too common to tell policies apart. Plain word matching would otherwise count
 * nearly every line for "what", "the" or "can".
 */
const STOP_WORDS = new Set(
  (
    "about after all also and any are can could did does for from get had has have " +
    "her his how its may might much must not our out own she should than that the " +
    "their them then there these they this those use was were what when where which " +
    "who whom why will with would you your"
  ).split(" "),
);

/** A text's lowercase words: letters and digits, so "$200," gives "200". */
function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** The question's words worth matching: three letters or more, no common words. */
function questionWords(question: string): Set<string> {
  return new Set(
    wordsOf(question).filter(
      (word) => word.length >= 3 && !STOP_WORDS.has(word),
    ),
  );
}

/**
 * The policies that mention the question's words, the highest score first (ties by
 * title), each with the lines that matched. Words match whole and case-insensitively.
 * A question with no words worth matching finds nothing.
 */
export function searchPolicies(
  question: string,
  policies: Policy[] = readPolicies(),
): PolicyMatch[] {
  const words = questionWords(question);
  if (words.size === 0) return [];
  const mentions = (text: string) =>
    wordsOf(text).some((word) => words.has(word));

  const matches: PolicyMatch[] = [];
  for (const policy of policies) {
    const lines = policy.body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && mentions(line));
    const title = new Set(wordsOf(policy.title));
    const inTitle = [...words].filter((word) => title.has(word)).length;
    const score = lines.length + inTitle * TITLE_WEIGHT;
    if (score > 0) {
      matches.push({ slug: policy.slug, title: policy.title, score, lines });
    }
  }
  return matches.sort(
    (a, b) => b.score - a.score || a.title.localeCompare(b.title),
  );
}
