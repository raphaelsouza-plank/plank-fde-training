import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import {
  DATE_FORMAT,
  PRIORITY_VARIANTS,
  STATUS_VARIANTS,
} from "@/components/requests-table";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { pageMetadata } from "@/lib/metadata";
import {
  getRequest,
  PRIORITY_LABELS,
  STATUS_LABELS,
  TEAM_LABELS,
} from "@/lib/requests";

import { StatusButtons } from "./status-buttons";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return pageMetadata({
    title: getRequest(id)?.title ?? "Request",
    description: "A work request with its team, priority and status.",
    path: `/requests/${id}`,
  });
}

// The back link is static; the request is read per request and streams in.
export default function RequestPage({ params }: Props) {
  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-16">
      <Link
        href="/requests"
        className={buttonVariants({ variant: "ghost", size: "sm" })}
      >
        <ArrowLeft aria-hidden data-icon="inline-start" />
        All requests
      </Link>

      <Suspense
        fallback={
          <p className="mt-8 text-sm text-muted-foreground">Loading request…</p>
        }
      >
        <RequestDetail params={params} />
      </Suspense>
    </main>
  );
}

async function RequestDetail({ params }: Props) {
  // The list lives in server memory and changes at runtime: never prerender it.
  await connection();
  const { id } = await params;
  const request = getRequest(id);
  if (!request) notFound();

  return (
    <article className="mt-8">
      <h1 className="text-2xl font-semibold tracking-tight">{request.title}</h1>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Badge variant="outline">{TEAM_LABELS[request.team]}</Badge>
        <Badge variant={PRIORITY_VARIANTS[request.priority]}>
          {PRIORITY_LABELS[request.priority]}
        </Badge>
        <Badge variant={STATUS_VARIANTS[request.status]}>
          {STATUS_LABELS[request.status]}
        </Badge>
        <time
          dateTime={request.createdAt.toISOString()}
          className="text-sm text-muted-foreground"
        >
          {DATE_FORMAT.format(request.createdAt)}
        </time>
      </div>

      {request.details && (
        <p className="mt-6 whitespace-pre-wrap text-pretty">
          {request.details}
        </p>
      )}

      <section aria-labelledby="change-status" className="mt-10">
        <h2 id="change-status" className="text-sm font-medium">
          Change status
        </h2>
        <div className="mt-3">
          <StatusButtons request={request} />
        </div>
      </section>
    </article>
  );
}
