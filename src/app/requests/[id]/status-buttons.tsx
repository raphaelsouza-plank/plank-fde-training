import { PendingButton } from "@/components/pending-button";
import { STATUS_LABELS, STATUSES, type WorkRequest } from "@/lib/request-model";

import { changeStatus } from "./actions";

/**
 * One button for each status the request is not in. Each is a form bound to the
 * changeStatus Server Action, so it works before (or without) JavaScript; with it,
 * the pressed button is disabled and says "Moving…" while the change runs.
 */
export function StatusButtons({
  request,
}: {
  request: Pick<WorkRequest, "id" | "status">;
}) {
  const others = STATUSES.filter((status) => status !== request.status);

  return (
    <div className="flex flex-wrap gap-2">
      {others.map((status) => (
        <form key={status} action={changeStatus.bind(null, request.id, status)}>
          <PendingButton type="submit" variant="outline" busyLabel="Moving…">
            Move to {STATUS_LABELS[status]}
          </PendingButton>
        </form>
      ))}
    </div>
  );
}
