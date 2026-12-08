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
/** Where a request is in its life. Every new request starts open. */
export const STATUSES = ["open", "in_progress", "done"] as const;

/** How each value reads in the UI. */
export const TEAM_LABELS: Record<Team, string> = {
  engineering: "Engineering",
  design: "Design",
  product: "Product",
  operations: "Operations",
};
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
export type Team = (typeof TEAMS)[number];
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

// Kept on globalThis so every module instance shares one list: in development,
// hot reloading re-evaluates this module, which would otherwise start a new list.
const store = globalThis as typeof globalThis & {
  workbotRequests?: WorkRequest[];
};

function requests(): WorkRequest[] {
  return (store.workbotRequests ??= []);
}

/**
 * Validates the input with NewRequestSchema, stores it as an open request and returns
 * it.
 * Throws a ZodError on invalid input and stores nothing; callers that need field
 * errors should use `NewRequestSchema.safeParse` first.
 */
export function createRequest(input: NewRequestInput): WorkRequest {
  const request: WorkRequest = {
    ...NewRequestSchema.parse(input),
    id: crypto.randomUUID(),
    status: "open",
    createdAt: new Date(),
  };
  requests().push(request);
  return request;
}


/**
 * The stored requests that match every given filter (all of them by default), newest
 * first. The returned array is a copy.
 */
export function listRequests({
  team,
  status,
}: RequestFilters = {}): WorkRequest[] {
  return requests()
    .filter(
      (request) =>
        (!team || request.team === team) &&
        (!status || request.status === status),
    )
    .toReversed();
}

/** The stored request with this id, or undefined when there is none. */
export function getRequest(id: string): WorkRequest | undefined {
  return requests().find((request) => request.id === id);
}

/**
 * Sets the status of the request with this id and returns the updated request, or
 * undefined (changing nothing) if there is none.
 */
export function updateRequestStatus(
  id: string,
  status: Status,
): WorkRequest | undefined {
  const request = getRequest(id);
  if (request) request.status = status;
  return request;
}

/** How many stored requests have each status. Every status is present, 0 if none. */
export function countRequestsByStatus(): Record<Status, number> {
  const counts = Object.fromEntries(
    STATUSES.map((status) => [status, 0]),
  ) as Record<Status, number>;
  for (const { status } of requests()) counts[status] += 1;
  return counts;
}
