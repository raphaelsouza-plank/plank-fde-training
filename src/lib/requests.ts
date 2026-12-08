import "server-only";

import {
  NewRequestSchema,
  STATUSES,
  type NewRequestInput,
  type RequestFilters,
  type Status,
  type WorkRequest,
} from "@/lib/request-model";

/**
 * Queries over the stored work requests. For now they are kept in a list in server
 * memory. The model they use (schemas, constants, labels) is `src/lib/request-model.ts`.
 */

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
