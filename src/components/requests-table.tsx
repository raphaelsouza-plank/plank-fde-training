import { Inbox, Plus } from "lucide-react";
import Link from "next/link";

import { PriorityBadge, StatusBadge } from "@/components/request-badges";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { TEAM_LABELS } from "@/lib/requests";
import { type WorkRequest } from "@/lib/request-model";

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** A table of requests, one row per request in the order given; titles link to each. */
export function RequestsTable({ requests }: { requests: WorkRequest[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Title</TableHead>
          <TableHead>Team</TableHead>
          <TableHead>Priority</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Created</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {requests.map((request) => (
          <TableRow key={request.id}>
            <TableCell className="max-w-xs truncate font-medium">
              <Link
                href={`/requests/${request.id}`}
                className="underline-offset-4 hover:underline"
              >
                {request.title}
              </Link>
            </TableCell>
            <TableCell>{TEAM_LABELS[request.team]}</TableCell>
            <TableCell>
              <PriorityBadge priority={request.priority} />
            </TableCell>
            <TableCell>
              <StatusBadge status={request.status} />
            </TableCell>
            <TableCell className="text-muted-foreground">
              <time dateTime={request.createdAt.toISOString()}>
                {DATE_FORMAT.format(request.createdAt)}
              </time>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Shown instead of the table when there are no requests yet; `canFile` adds the button to file one. */
export function RequestsEmpty({ canFile }: { canFile: boolean }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-16 text-center">
      <Inbox aria-hidden className="size-8 text-muted-foreground" />
      <h2 className="font-medium">No requests yet</h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        When someone asks a team for work, it shows up here.
      </p>
      {canFile ? (
        <Link
          href="/requests/new"
          className={buttonVariants({ variant: "outline", className: "mt-2" })}
        >
          <Plus aria-hidden />
          Create the first request
        </Link>
      ) : null}
    </div>
  );
}
