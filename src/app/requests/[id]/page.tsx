import { ArrowLeft } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import {
  PriorityBadge,
  StatusBadge,
  TeamBadge,
} from "@/components/request-badges";
import { track } from "@/lib/analytics";
import { listDocuments } from "@/lib/documents";
import { permits } from "@/lib/auth";
import { currentUser, requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { listRecordings } from "@/lib/recordings";
import { type WorkRequest } from "@/lib/request-model";
import { getRequest } from "@/lib/requests";

import { DocumentsSection } from "./documents-section";
import { RecordingUpload } from "./recording-upload";
import { RecordingsSection } from "./recordings-section";
import { StatusButtons } from "./status-buttons";
import { customer } from "@/lib/customer";

/**
 * Attaching a recording waits for every model call on its frames: a 2-minute recording
 * is 60 frames and 8 calls on the small model. Server Actions take the page's limit.
 */
export const maxDuration = 300;

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

/**
 * The request for this page's id, or the not-found page when there is none.
 *
 * With Cache Components the static shell has already started a 200 response, so an
 * unknown id shows the not-found page with a noindex tag rather than a 404 status.
 * A true 404 needs a Proxy check before rendering; now that requests are in a
 * database, a Proxy could query it too.
 */
async function findRequest(
  params: Promise<{ id: string }>,
): Promise<WorkRequest> {
  // Requests live in the database and change at runtime: never prerender them.
  await connection();
  const request = await getRequest((await params).id);
  if (!request) notFound();
  return request;
}

/**
 * The title names the request only for a signed-in caller: metadata renders apart from
 * the page, so it checks for itself before reading, and anyone else gets a plain title.
 */
export async function generateMetadata({
  params,
}: PageProps<"/requests/[id]">) {
  const user = await currentUser();
  if (!permits(user, "viewer")) {
    return pageMetadata({
      title: "Request",
      description: `A request filed with ${customer.assistant}.`,
      path: `/requests/${(await params).id}`,
    });
  }
  const request = await findRequest(params);

  return pageMetadata({
    title: request.title,
    description: `A ${request.priority} priority request for the ${request.team} team.`,
    path: `/requests/${request.id}`,
  });
}

// The back link is static; the request itself is read per request and streams in.
export default async function RequestPage({
  params,
}: PageProps<"/requests/[id]">) {
  const user = await requireUser("viewer");
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-16">
      <Link
        href="/requests"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        All requests
      </Link>

      <Suspense
        fallback={
          <p className="mt-6 text-sm text-muted-foreground">Loading request…</p>
        }
      >
        <RequestDetails params={params} canAct={permits(user, "employee")} />
      </Suspense>
    </main>
  );
}

/** The request; changing its status and adding a recording show only when `canAct`. */
async function RequestDetails({
  params,
  canAct,
}: {
  params: Promise<{ id: string }>;
  canAct: boolean;
}) {
  const request = await findRequest(params);
  const [recordings, documents] = await Promise.all([
    listRecordings(request.id),
    listDocuments(request.id),
  ]);
  // A status change's Server Action re-renders this page in its response (refresh());
  // that is not a new view, so only count renders that are not answering an action.
  if (!(await headers()).has("next-action")) {
    await track("request_viewed", {
      requestId: request.id,
      team: request.team,
      priority: request.priority,
      status: request.status,
    });
  }

  return (
    <article>
      <h1 className="mt-6 text-2xl font-semibold tracking-tight break-words">
        {request.title}
      </h1>

      <ul
        aria-label="Team, priority and status"
        className="mt-4 flex flex-wrap gap-2"
      >
        <li>
          <TeamBadge team={request.team} />
        </li>
        <li>
          <PriorityBadge priority={request.priority} />
        </li>
        <li>
          <StatusBadge status={request.status} />
        </li>
      </ul>

      <section aria-labelledby="details-heading" className="mt-10">
        <h2 id="details-heading" className="text-lg font-medium">
          Details
        </h2>
        {request.details ? (
          <p className="mt-2 text-sm break-words whitespace-pre-wrap">
            {request.details}
          </p>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">
            No details given.
          </p>
        )}
      </section>

      <DocumentsSection documents={documents} />

      {canAct ? (
        <section aria-labelledby="change-status" className="mt-10">
          <h2 id="change-status" className="text-lg font-medium">
            Change status
          </h2>
          <div className="mt-3">
            <StatusButtons request={request} />
          </div>
        </section>
      ) : null}

      <section aria-labelledby="recordings-heading" className="mt-10">
        <h2 id="recordings-heading" className="text-lg font-medium">
          Recordings
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {customer.assistant} looks at a picture every 2 seconds and keeps its
          notes and a timeline, not the video. It doesn&apos;t hear the sound.
        </p>
        <RecordingsSection recordings={recordings} />
        {canAct ? (
          <div className="mt-4">
            <RecordingUpload requestId={request.id} />
          </div>
        ) : null}
      </section>

      <p className="mt-10 text-sm text-muted-foreground">
        Created{" "}
        <time dateTime={request.createdAt.toISOString()}>
          {DATE_FORMAT.format(request.createdAt)} UTC
        </time>
      </p>
    </article>
  );
}
