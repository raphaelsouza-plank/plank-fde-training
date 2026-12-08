"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { STATUSES } from "@/lib/request-model";
import { track } from "@/lib/analytics";
import { getRequest, updateRequest } from "@/lib/requests";

// Bound arguments are sent back by the browser, so they are untrusted input.
const ChangeStatusSchema = z.object({
  id: z.uuid(),
  status: z.enum(STATUSES),
});

/**
 * Server Action behind each status button on the detail page, bound to a request id
 * and the new status. Updates the request, then refreshes the page so it shows the new
 * status. Invalid input or an unknown id changes nothing.
 */
export async function changeStatus(id: string, status: string): Promise<void> {
  const input = ChangeStatusSchema.safeParse({ id, status });
  if (!input.success) return;

  const before = await getRequest(input.data.id);
  const updated = await updateRequest(input.data.id, {
    status: input.data.status,
  });
  if (!updated) return;

  await track("request_status_changed", {
    requestId: updated.id,
    team: updated.team,
    priority: updated.priority,
    previousStatus: before?.status ?? null,
    status: updated.status,
  });
  refresh();
}
