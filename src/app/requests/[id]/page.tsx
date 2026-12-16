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
import { pageMetadata } from "@/lib/metadata";
import { listRecordings } from "@/lib/recordings";
import { type WorkRequest } from "@/lib/request-model";
import { getRequest } from "@/lib/requests";
import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import {
  clock,
  DESCRIBE_BATCH,
  formatSpan,
  FRAME_EVERY_SECONDS,
} from "@/lib/video";

import { DocumentsSection } from "./documents-section";
import { RecordingQuestion } from "./recording-question";
import { RecordingUpload } from "./recording-upload";
import { StatusButtons } from "./status-buttons";

/**
 * The longest stretch of a recording an attach reads: 80 frames, 2 seconds apart (2:40),
 * as many as one hour's turns pay for (attachRecording's MAX_ATTACH_FRAMES).
 */
const READ_SECONDS =
  DESCRIBE_BATCH * CHAT_REQUESTS_PER_HOUR * FRAME_EVERY_SECONDS;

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

export async function generateMetadata({
  params,
}: PageProps<"/requests/[id]">) {
  const request = await findRequest(params);

  return pageMetadata({
    title: request.title,
    description: `A ${request.priority} priority request for the ${request.team} team.`,
    path: `/requests/${request.id}`,
  });
}

// The back link is static; the request itself is read per request and streams in.
export default function RequestPage({ params }: PageProps<"/requests/[id]">) {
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
        <RequestDetails params={params} />
      </Suspense>
    </main>
  );
}

async function RequestDetails({ params }: { params: Promise<{ id: string }> }) {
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

      <section aria-labelledby="change-status" className="mt-10">
        <h2 id="change-status" className="text-lg font-medium">
          Change status
        </h2>
        <div className="mt-3">
          <StatusButtons request={request} />
        </div>
      </section>

      <section aria-labelledby="recordings-heading" className="mt-10">
        <h2 id="recordings-heading" className="text-lg font-medium">
          Recordings
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          WorkBot looks at a picture every 2 seconds and keeps its notes and a
          timeline, not the video. It doesn&apos;t hear the sound.
        </p>
        {recordings.length > 0 ? (
          <ul className="mt-4 flex flex-col gap-6">
            {recordings.map((recording) => (
              <li
                key={recording.id}
                className="flex flex-col gap-3 rounded-lg border border-border p-4"
              >
                <div>
                  <p className="font-medium break-words">{recording.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {recording.seconds === null
                      ? "Length unknown"
                      : clock(recording.seconds)}{" "}
                    · read{" "}
                    <time dateTime={recording.createdAt.toISOString()}>
                      {DATE_FORMAT.format(recording.createdAt)} UTC
                    </time>
                  </p>
                </div>
                {recording.seconds !== null &&
                recording.seconds > READ_SECONDS ? (
                  <p className="text-sm text-muted-foreground">
                    WorkBot read only the first {clock(READ_SECONDS)}.
                  </p>
                ) : null}
                <ol
                  aria-label="Timeline"
                  className="flex flex-col gap-1 text-sm"
                >
                  {recording.summary.map((span, index) => (
                    <li key={index} className="font-mono text-xs leading-5">
                      {formatSpan(span)}
                    </li>
                  ))}
                </ol>
                <RecordingQuestion recordingId={recording.id} />
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-4">
          <RecordingUpload requestId={request.id} />
        </div>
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
