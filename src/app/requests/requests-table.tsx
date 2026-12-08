import { Inbox, Plus } from "lucide-react";
import Link from "next/link";
import type { ComponentProps } from "react";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  TEAM_LABELS,
  type Priority,
  type Status,
  type WorkRequest,
} from "@/lib/requests";

type BadgeVariant = ComponentProps<typeof Badge>["variant"];

/** Louder badges for more urgent work. */
const PRIORITY_VARIANTS: Record<Priority, BadgeVariant> = {
  urgent: "destructive",
  high: "default",
  medium: "secondary",
  low: "outline",
};

/** Open work stands out; finished work fades back. */
const STATUS_VARIANTS: Record<Status, BadgeVariant> = {
  open: "default",
  in_progress: "secondary",
  done: "outline",
};

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** The table of requests on /requests, one row per request in the order given. */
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
              {request.title}
            </TableCell>
            <TableCell>{TEAM_LABELS[request.team]}</TableCell>
            <TableCell>
              <Badge variant={PRIORITY_VARIANTS[request.priority]}>
                {PRIORITY_LABELS[request.priority]}
              </Badge>
            </TableCell>
            <TableCell>
              <Badge variant={STATUS_VARIANTS[request.status]}>
                {STATUS_LABELS[request.status]}
              </Badge>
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

/** Shown on /requests instead of the table when there are no requests yet. */
export function RequestsEmpty() {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-16 text-center">
      <Inbox aria-hidden className="size-8 text-muted-foreground" />
      <h2 className="font-medium">No requests yet</h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        When someone asks a team for work, it shows up here.
      </p>
      <Link
        href="/requests/new"
        className={buttonVariants({ variant: "outline", className: "mt-2" })}
      >
        <Plus aria-hidden />
        Create the first request
      </Link>
    </div>
  );
}
