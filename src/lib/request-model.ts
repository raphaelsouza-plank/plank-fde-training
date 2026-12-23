import { z } from "zod";

import { customer } from "./customer.ts";

/**
 * The work request model: what a request is, its allowed values and how they read, and
 * the schemas that validate requests and the list's filters. No database code, so
 * Client Components may import it. The queries live in `src/lib/requests.ts`.
 */

/** The customer's teams (`content/customer.json`), in its order. */
export const TEAMS = customer.teams.map((team) => team.id) as [
  string,
  ...string[],
];
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
/** Where a request is in its life. Every new request starts open. */
export const STATUSES = ["open", "in_progress", "done"] as const;

/** How each value reads in the UI. */
export const TEAM_LABELS: Record<Team, string> = Object.fromEntries(
  customer.teams.map((team) => [team.id, team.label]),
);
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
  status: z.enum(STATUSES),
  createdAt: z.date(),
});

/** Input before parsing: details and priority may be left out. */
export type NewRequestInput = z.input<typeof NewRequestSchema>;
export type NewRequest = z.output<typeof NewRequestSchema>;
export type WorkRequest = z.infer<typeof WorkRequestSchema>;
/** A team id from the customer's configuration: checked by `z.enum(TEAMS)`, not by the compiler. */
export type Team = string;
export type Priority = (typeof PRIORITIES)[number];
export type Status = (typeof STATUSES)[number];

/**
 * The /requests query (`?team=&status=`). It never fails: a missing, unknown or
 * repeated value reads as no filter, and other parameters are dropped.
 */
export const RequestFiltersSchema = z.object({
  team: z.enum(TEAMS).optional().catch(undefined),
  status: z.enum(STATUSES).optional().catch(undefined),
});

export type RequestFilters = z.infer<typeof RequestFiltersSchema>;

/** Reads the filters from a page's search params; anything not understood is ignored. */
export function parseRequestFilters(
  searchParams: Record<string, string | string[] | undefined>,
): RequestFilters {
  return RequestFiltersSchema.parse(searchParams);
}

/** The address of the list with these filters, e.g. `/requests?team=design&status=open`. */
export function requestsHref({ team, status }: RequestFilters): string {
  const query = new URLSearchParams();
  if (team) query.set("team", team);
  if (status) query.set("status", status);
  const search = query.toString();
  return search ? `/requests?${search}` : "/requests";
}
