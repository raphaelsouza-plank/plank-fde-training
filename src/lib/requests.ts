import "server-only";

import { z } from "zod";

/**
 * Work requests: what a team asks WorkBot to route. This module owns the request
 * schema and, for now, keeps requests in a list in server memory.
 */

export const TEAMS = [
  "engineering",
  "design",
  "product",
  "operations",
] as const;
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;

export const TITLE_MAX_LENGTH = 120;
export const DETAILS_MAX_LENGTH = 2000;

/** What someone submits: text is trimmed, details and priority are optional. */
export const NewRequestSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title is required.")
    .max(
      TITLE_MAX_LENGTH,
      `Title must be ${TITLE_MAX_LENGTH} characters or fewer.`,
    ),
  details: z
    .string()
    .trim()
    .max(
      DETAILS_MAX_LENGTH,
      `Details must be ${DETAILS_MAX_LENGTH} characters or fewer.`,
    )
    .default(""),
  team: z.enum(TEAMS, "Choose a team."),
  priority: z.enum(PRIORITIES, "Choose a priority.").default("medium"),
});

/** A stored request: the submitted fields plus what the store assigns. */
export const WorkRequestSchema = NewRequestSchema.extend({
  id: z.uuid(),
  createdAt: z.date(),
});

/** Input before parsing: details and priority may be left out. */
export type NewRequestInput = z.input<typeof NewRequestSchema>;
export type NewRequest = z.output<typeof NewRequestSchema>;
export type WorkRequest = z.infer<typeof WorkRequestSchema>;
export type Team = (typeof TEAMS)[number];
export type Priority = (typeof PRIORITIES)[number];

// Kept on globalThis so every module instance shares one list: in development,
// hot reloading re-evaluates this module, which would otherwise start a new list.
const store = globalThis as typeof globalThis & {
  workbotRequests?: WorkRequest[];
};

function requests(): WorkRequest[] {
  return (store.workbotRequests ??= []);
}

/**
 * Validates the input with NewRequestSchema, stores it and returns the new request.
 * Throws a ZodError on invalid input and stores nothing; callers that need field
 * errors should use `NewRequestSchema.safeParse` first.
 */
export function createRequest(input: NewRequestInput): WorkRequest {
  const request: WorkRequest = {
    ...NewRequestSchema.parse(input),
    id: crypto.randomUUID(),
    createdAt: new Date(),
  };
  requests().push(request);
  return request;
}

/** Every stored request, newest first. The returned array is a copy. */
export function listRequests(): WorkRequest[] {
  return requests().toReversed();
}
