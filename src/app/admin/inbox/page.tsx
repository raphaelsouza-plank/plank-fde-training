import { connection } from "next/server";
import { Suspense } from "react";

import { listInbox } from "@/lib/inbox";
import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { listNotifications } from "@/lib/notify";

import { AutoRefresh } from "./auto-refresh";
import { InboxTable, isRunning, Outbox } from "./inbox-table";
import { InboxUpload } from "./inbox-upload";
import { RemindersButton } from "./review-buttons";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  title: "Inbox",
  description: `Documents ${customer.assistant} reads, reviews and files, and the messages it would send.`,
  path: "/admin/inbox",
});

/**
 * The inbox: upload documents, watch each run read and file them, approve or reject
 * the ones that wait for review, and see the outbox. The rows come from the database,
 * which each step of a run writes to, never from the engine.
 */
export default async function InboxPage() {
  const user = await requireUser("viewer");
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Upload up to 10 PDFs, images, Word documents or Excel workbooks at once.{" "}
        {customer.assistant} reads each one, files it when it&apos;s sure of
        every field, and asks a reviewer when it isn&apos;t. A web page goes
        through the documents API instead.
      </p>
      {permits(user, "employee") ? (
        <div className="mt-6">
          <InboxUpload />
        </div>
      ) : null}
      <Suspense
        fallback={
          <p className="mt-10 text-sm text-muted-foreground">Loading…</p>
        }
      >
        <InboxContents canAct={permits(user, "employee")} />
      </Suspense>
    </main>
  );
}

/** The runs and the outbox; the review and reminders buttons only for an employee or above. */
async function InboxContents({ canAct }: { canAct: boolean }) {
  // The inbox changes as runs finish: never prerender it.
  await connection();
  const [items, notifications] = await Promise.all([
    listInbox(),
    listNotifications(),
  ]);

  return (
    <>
      <AutoRefresh active={items.some(isRunning)} />
      <section aria-labelledby="documents-heading" className="mt-10">
        <h2 id="documents-heading" className="text-lg font-medium">
          Documents
        </h2>
        <InboxTable items={items} canReview={canAct} />
      </section>
      <section aria-labelledby="outbox-heading" className="mt-10">
        <h2 id="outbox-heading" className="text-lg font-medium">
          Outbox
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          What a mail or chat integration would send. Reminders run every
          morning at 9 (UTC).
        </p>
        {canAct ? (
          <div className="mt-3">
            <RemindersButton />
          </div>
        ) : null}
        <Outbox notifications={notifications} />
      </section>
    </>
  );
}
