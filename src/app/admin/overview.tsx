import Link from "next/link";

import { RequestsEmpty, RequestsTable } from "@/components/requests-table";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  STATUS_LABELS,
  STATUSES,
  type Status,
  type WorkRequest,
} from "@/lib/request-model";

/** How many of the latest requests the overview lists. */
export const LATEST_COUNT = 5;

/**
 * The /admin overview: one card per status with its count, then the latest requests.
 * `latest` is newest first; only the first LATEST_COUNT are shown.
 */
export function Overview({
  counts,
  latest,
  canFile,
}: {
  counts: Record<Status, number>;
  latest: WorkRequest[];
  /** Whether the empty state offers to file one (an employee or above). */
  canFile: boolean;
}) {
  return (
    <div className="flex flex-col gap-10">
      <section aria-labelledby="status-heading">
        <h2 id="status-heading" className="sr-only">
          Requests by status
        </h2>
        <ul className="grid gap-4 sm:grid-cols-3">
          {STATUSES.map((status) => (
            <li key={status}>
              <Card data-status={status}>
                <CardHeader>
                  <CardDescription>{STATUS_LABELS[status]}</CardDescription>
                  <CardTitle className="text-3xl tabular-nums">
                    {counts[status]}
                  </CardTitle>
                </CardHeader>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="latest-heading">
        <div className="mb-4 flex items-baseline justify-between gap-4">
          <h2 id="latest-heading" className="text-lg font-medium">
            Latest requests
          </h2>
          <Link
            href="/requests"
            className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            View all
          </Link>
        </div>
        {latest.length > 0 ? (
          <RequestsTable requests={latest.slice(0, LATEST_COUNT)} />
        ) : (
          <RequestsEmpty canFile={canFile} />
        )}
      </section>
    </div>
  );
}
