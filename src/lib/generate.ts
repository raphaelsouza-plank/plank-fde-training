import "server-only";

import { buildUserPrompt, type Spec } from "@json-render/core";
import { streamText, type LanguageModel } from "ai";

import { catalog } from "@/lib/catalog";
import type { RequestSummary } from "@/lib/requests";

/**
 * Generated views: the model builds a page from the component catalog
 * (`src/lib/catalog.ts`) and streams it as JSON patches, one per line. The request
 * figures go in the instructions, not the user's message, so a follow-up edit sees the
 * same numbers; an edit sends the page on screen too, so the model changes it instead of
 * starting over.
 */

/** Output tokens one view may take; a dashboard is a few thousand. */
export const GENERATE_MAX_OUTPUT_TOKENS = 8_000;

/** Characters of the user's prompt the model sees. */
export const GENERATE_PROMPT_LENGTH = 2_000;

/** The figures as the model reads them: counts, and the latest requests' main fields. */
function figures(summary: RequestSummary) {
  return {
    total: summary.total,
    byStatus: summary.byStatus,
    byTeam: summary.byTeam,
    byPriority: summary.byPriority,
    latest: summary.latest.map((request) => ({
      title: request.title,
      team: request.team,
      priority: request.priority,
      status: request.status,
      createdAt: request.createdAt.toISOString(),
    })),
  };
}

/**
 * The system instructions: the catalog's prompt (its components, actions and the JSON
 * patch format), WorkBot's rules for views, and the request figures to build from.
 */
export function generateInstructions(summary: RequestSummary): string {
  const prompt = catalog.prompt({
    system:
      "You are WorkBot's view builder. You build pages for the company's employees from WorkBot's request data, using only the components below.",
    customRules: [
      "Build every number, chart and table from THE REQUESTS below: use these numbers as they are and never invent figures.",
      "Use a Page as the root, with a title that says what the page shows.",
      "When there are no requests, say so with an Alert instead of showing empty charts.",
    ],
  });
  return [
    prompt,
    "THE REQUESTS (use these numbers as they are and never invent figures):",
    JSON.stringify(figures(summary), null, 2),
  ].join("\n\n");
}

/** The user's message: their prompt, and for an edit the page on screen. */
export function generateUserPrompt(
  prompt: string,
  currentSpec?: Spec | null,
): string {
  return buildUserPrompt({
    prompt,
    currentSpec: currentSpec ?? null,
    maxPromptLength: GENERATE_PROMPT_LENGTH,
  });
}

/** Streams the model's view as a text response of JSON patch lines. */
export function streamView(options: {
  model: LanguageModel;
  summary: RequestSummary;
  prompt: string;
  currentSpec?: Spec | null;
  headers?: HeadersInit;
  signal?: AbortSignal;
}): Response {
  const result = streamText({
    model: options.model,
    system: generateInstructions(options.summary),
    prompt: generateUserPrompt(options.prompt, options.currentSpec),
    maxOutputTokens: GENERATE_MAX_OUTPUT_TOKENS,
    abortSignal: options.signal,
  });
  return result.toTextStreamResponse({ headers: options.headers });
}
