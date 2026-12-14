import "server-only";

import { z } from "zod";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for `pnpm chat`.
import { readPolicies, searchPolicies, type Policy } from "./policies.ts";
import { tool } from "./tools.ts";

/**
 * The knowledge base tools: searching the company policies and reading one in full,
 * built with the tool registry's `tool()`, so any agent can use them. Each takes the
 * policies it works on, the ones in `content/knowledge/policies/` unless a caller passes its own.
 */

/** Policies and lines search_knowledge_base shows at most, to keep results short. */
export const MAX_POLICIES = 5;
export const MAX_LINES = 10;

/** search_knowledge_base: the policies that mention a question's words, best first. */
export function searchKnowledgeBase(policies: Policy[] = readPolicies()) {
  return tool({
    name: "search_knowledge_base",
    description:
      "Searches the company policies for a question's words. Returns the matching " +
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
