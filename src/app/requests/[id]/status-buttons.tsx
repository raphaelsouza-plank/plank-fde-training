import { Button } from "@/components/ui/button";
import { STATUS_LABELS, STATUSES, type WorkRequest } from "@/lib/request-model";

import { changeStatus } from "./actions";

/**
 * One button for each status the request is not in. Each is a form bound to the
 * changeStatus Server Action, so it works before (or without) JavaScript.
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
          <Button type="submit" variant="outline">
            Move to {STATUS_LABELS[status]}
          </Button>
        </form>
      ))}
    </div>
  );
}
