import { z } from "zod";

/**
 * The work request model: what a request is, its allowed values and how they read, and
 * the schemas that validate requests and the list's filters. It names no customer, so
 * Client Components may import it: `requestModel(teams)` builds the schemas for a list
 * of teams, and `src/lib/requests.ts` builds the real ones from the served customer on
 * the server. `RequestDraftSchema` checks what a client composes, a team being any
 * name; the server checks the team. The queries live in `src/lib/requests.ts`.
 */

export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
/** Where a request is in its life. Every new request starts open. */
export const STATUSES = ["open", "in_progress", "done"] as const;

/** How each value reads in the UI. */
export const PRIORITY_LABELS: Record<Priority, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  urgent: "Urgent",
};
export const STATUS_LABELS: Record<Status, string> = {
  open: "Open",
  in_progress: "In progress",
  done: "Done",
};

export const TITLE_MAX_LENGTH = 120;
export const DETAILS_MAX_LENGTH = 2000;

/** What someone submits, with `team` checked as given: text is trimmed, details and priority are optional. */
const requestSchema = <T extends z.ZodType<string>>(team: T) =>
  z.object({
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
    team,
    priority: z.enum(PRIORITIES, "Choose a priority.").default("medium"),
  });

/**
 * What a client component composes, such as a generated form's request: any team name,
 * since the browser doesn't know the customer's teams. The server checks it again with
 * the real schema before anything is stored.
 */
export const RequestDraftSchema = requestSchema(
  z.string("Choose a team.").trim().min(1, "Choose a team."),
);
export type RequestDraft = z.output<typeof RequestDraftSchema>;

/** A team id from the customer's configuration: checked by `z.enum(teams)`, not by the compiler. */
export type Team = string;
/** Input before parsing: details and priority may be left out. */
export type NewRequestInput = z.input<typeof RequestDraftSchema>;
export type NewRequest = RequestDraft;

/** What the store assigns a request. */
const stored = {
  id: z.uuid(),
  status: z.enum(STATUSES),
  createdAt: z.date(),
};
export type WorkRequest = z.infer<
  ReturnType<typeof RequestDraftSchema.extend<typeof stored>>
>;
export type Priority = (typeof PRIORITIES)[number];
export type Status = (typeof STATUSES)[number];

/** The /requests list's filters, read from its query (`?team=&status=`) by RequestFiltersSchema. */
export type RequestFilters = { team?: Team; status?: Status };

/**
 * The schemas for a customer with these teams: a new request's (`team` one of them), a
 * stored request's, and the list's filters, which never fail: a missing, unknown or
 * repeated value reads as no filter, and other parameters are dropped.
 */
export function requestModel(teams: readonly [Team, ...Team[]]) {
  const NewRequestSchema = requestSchema(z.enum(teams, "Choose a team."));
  return {
    NewRequestSchema,
    /** A stored request: the submitted fields plus what the store assigns. */
    WorkRequestSchema: NewRequestSchema.extend(stored),
    RequestFiltersSchema: z.object({
      team: z.enum(teams).optional().catch(undefined),
      status: z.enum(STATUSES).optional().catch(undefined),
    }),
  };
}

/** The address of the list with these filters, e.g. `/requests?team=design&status=open`. */
export function requestsHref({ team, status }: RequestFilters): string {
  const query = new URLSearchParams();
  if (team) query.set("team", team);
  if (status) query.set("status", status);
  const search = query.toString();
  return search ? `/requests?${search}` : "/requests";
}
