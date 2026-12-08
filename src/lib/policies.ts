import "server-only";

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse as parseYaml } from "yaml";
import { z } from "zod";

/**
 * Company policies: Markdown files with YAML front matter in `content/policies/`. The
 * file name, without `.md`, is the policy's slug and its address at /policies/<slug>.
 * This module is the only one that reads them, and it validates every file: a file
 * with missing or invalid front matter throws, so a bad policy fails the build.
 */

/** Lowercase words joined by single hyphens, e.g. "remote-work". */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const POLICY_OWNERS = [
  "finance",
  "people",
  "security",
  "legal",
  "operations",
] as const;

export const POLICY_OWNER_LABELS: Record<PolicyOwner, string> = {
  finance: "Finance",
  people: "People",
  security: "Security",
  legal: "Legal",
  operations: "Operations",
};

/** The front matter every policy file must open with. Unknown keys are rejected. */
export const PolicyFrontMatterSchema = z.strictObject({
  title: z.string().trim().min(1, "title is required."),
  summary: z.string().trim().min(1, "summary is required."),
  owner: z.enum(POLICY_OWNERS),
  // A calendar date as YYYY-MM-DD. YAML would turn an unquoted date into a Date at
  // midnight UTC, so the reader keeps it as text (see parsePolicy).
  updated: z.iso.date("updated must be a date as YYYY-MM-DD."),
});

export const PolicySchema = PolicyFrontMatterSchema.extend({
  slug: z.string().regex(SLUG_PATTERN, "slug must be kebab-case."),
  body: z.string().trim().min(1, "body is required."),
});

export type PolicyOwner = (typeof POLICY_OWNERS)[number];
export type PolicyFrontMatter = z.infer<typeof PolicyFrontMatterSchema>;
export type Policy = z.infer<typeof PolicySchema>;
/** A policy without its body, for lists. */
export type PolicySummary = Omit<Policy, "body">;

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/**
 * Splits one policy file into front matter and Markdown body, and validates both.
 * Throws an Error naming the slug and every problem when the file is invalid.
 */
export function parsePolicy(slug: string, source: string): Policy {
  const match = FRONT_MATTER.exec(source);
  if (!match) {
    throw new Error(
      `Policy "${slug}" must start with front matter between --- lines.`,
    );
  }
  const [, yaml, body] = match;

  let frontMatter: unknown;
  try {
    // The core schema reads dates as plain strings instead of Date objects.
    frontMatter = parseYaml(yaml, { schema: "core" });
  } catch (error) {
    throw new Error(`Policy "${slug}" has invalid YAML front matter.`, {
      cause: error,
    });
  }

  const result = PolicySchema.safeParse({
    ...(typeof frontMatter === "object" ? frontMatter : {}),
    slug,
    body,
  });
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Policy "${slug}" is invalid: ${problems}`);
  }
  return result.data;
}

/** A policy file as read from disk: its name, such as "travel.md", and its text. */
export type PolicyFile = { name: string; source: string };

/** Markdown files in the folder that are not policies: notes for Claude Code. */
const NOT_POLICIES = new Set(["CLAUDE.md"]);

/**
 * Validates every `.md` file except those in NOT_POLICIES and returns the policies
 * sorted by title. Any other `.md` file must be a valid policy.
 */
export function parsePolicies(files: PolicyFile[]): Policy[] {
  return files
    .filter(({ name }) => name.endsWith(".md") && !NOT_POLICIES.has(name))
    .map(({ name, source }) =>
      parsePolicy(name.slice(0, -".md".length), source),
    )
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Reads and validates every policy in `content/policies/`, sorted by title. */
export function readPolicies(): Policy[] {
  // The directory is spelled out in each call so the build can trace exactly these
  // files into the server output, instead of the whole project.
  const names = readdirSync(path.join(process.cwd(), "content", "policies"));
  return parsePolicies(
    names.map((name) => ({
      name,
      source: readFileSync(
        path.join(process.cwd(), "content", "policies", name),
        "utf8",
      ),
    })),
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
