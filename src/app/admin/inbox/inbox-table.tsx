import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { type InboxItem, type InboxStatus } from "@/lib/inbox";
import { type Notification } from "@/lib/notify";

import { ReviewButtons } from "./review-buttons";

const TIME = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/** How each status reads on the page. */
export const STATUS_LABELS: Record<InboxStatus, string> = {
  received: "Received",
  extracted: "Read",
  awaiting_review: "Needs review",
  stored: "Filed",
  rejected: "Rejected",
  expired: "Expired",
  failed: "Failed",
};

const KIND_LABELS: Record<string, string> = {
  invoice: "Invoice",
  email: "Email",
  letter: "Letter or form",
  job_posting: "Job posting",
  contract: "Contract",
};

/** The statuses whose run is still going, so the page keeps refreshing. */
export function isRunning(item: InboxItem): boolean {
  return item.status === "received" || item.status === "extracted";
}

/**
 * The inbox's documents, newest first: name, kind, status, the fields to check and when
 * it arrived; Approve and Reject on the ones that wait, a link to the request on the
 * ones filed, and the error on the ones that failed.
 */
export function InboxTable({
  items,
  canReview,
}: {
  items: InboxItem[];
  /** Whether to show the approve and reject buttons, which need an employee. */
  canReview: boolean;
}) {
  if (items.length === 0) {
    return (
      <p className="mt-4 text-sm text-muted-foreground">
        No documents yet. Upload some to see them read and filed.
      </p>
    );
  }
  return (
    <div className="mt-4 overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-muted-foreground">
          <tr className="border-b border-border">
            <th className="py-2 pr-4 font-medium">Document</th>
            <th className="py-2 pr-4 font-medium">Kind</th>
            <th className="py-2 pr-4 font-medium">Status</th>
            <th className="py-2 pr-4 font-medium">To check</th>
            <th className="py-2 pr-4 font-medium">Received</th>
            <th className="py-2 font-medium">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={item.id}
              id={item.id}
              className="scroll-mt-20 border-b border-border align-top"
            >
              <td className="py-2 pr-4 break-words">
                {item.name}
                {!item.original && (
                  <span className="block text-xs text-muted-foreground">
                    Original deleted; its record stays.
                  </span>
                )}
              </td>
              <td className="py-2 pr-4">
                {item.kind ? KIND_LABELS[item.kind] : "—"}
              </td>
              <td className="py-2 pr-4">
                <Badge
                  variant={
                    item.status === "failed"
                      ? "destructive"
                      : item.status === "awaiting_review"
                        ? "default"
                        : "outline"
                  }
                >
                  {STATUS_LABELS[item.status]}
                </Badge>
              </td>
              <td className="py-2 pr-4">
                {item.review && item.review.length > 0
                  ? item.review.join(", ")
                  : "—"}
              </td>
              <td className="py-2 pr-4 whitespace-nowrap">
                <time dateTime={item.createdAt.toISOString()}>
                  {TIME.format(item.createdAt)} UTC
                </time>
              </td>
              <td className="py-2">
                {canReview && item.status === "awaiting_review" ? (
                  <div role="group" aria-label={`Review ${item.name}`}>
                    <ReviewButtons id={item.id} />
                  </div>
                ) : item.status === "stored" && item.requestId ? (
                  <Link
                    href={`/requests/${item.requestId}`}
                    className="underline underline-offset-4"
                  >
                    See the request
                  </Link>
                ) : item.status === "failed" && item.error ? (
                  <span className="text-xs text-destructive">{item.error}</span>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The outbox: the messages a mail or chat integration would send, newest first. */
export function Outbox({ notifications }: { notifications: Notification[] }) {
  if (notifications.length === 0) {
    return (
      <p className="mt-4 text-sm text-muted-foreground">Nothing to send yet.</p>
    );
  }
  return (
    <ul className="mt-4 flex flex-col gap-2 text-sm">
      {[...notifications].reverse().map((note) => (
        <li key={note.id} className="rounded-lg border border-border p-3">
          <p className="text-muted-foreground">
            To{" "}
            <span className="font-medium text-foreground">
              {note.recipient}
            </span>{" "}
            ·{" "}
            <time dateTime={note.createdAt.toISOString()}>
              {TIME.format(note.createdAt)} UTC
            </time>
          </p>
          <p className="mt-1 break-words">{note.message}</p>
          {note.link ? (
            <Link
              href={note.link}
              className="text-xs underline underline-offset-4"
            >
              {note.link}
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
