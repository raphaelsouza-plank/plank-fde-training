import { Plus } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { RequestsEmpty, RequestsTable } from "@/components/requests-table";
import { buttonVariants } from "@/components/ui/button";
import { Track } from "@/lib/analytics";
import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { type RequestFilters as Filters } from "@/lib/request-model";
import { listRequests, parseRequestFilters } from "@/lib/requests";

import { RequestFilters } from "./request-filters";

export const metadata = pageMetadata({
  title: "Requests",
  description:
    "Every work request, newest first, with its team, priority and status.",
  path: "/requests",
});

// The heading and button are static; the filters and list depend on the query and
// the stored requests, so they are read per request and stream in.
export default async function RequestsPage({
  searchParams,
}: PageProps<"/requests">) {
  const user = await requireUser("viewer");
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-16">
      <Track path="/requests" />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Requests</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Work asked of each team, newest first.
          </p>
        </div>
        {permits(user, "employee") ? (
          <Link href="/requests/new" className={buttonVariants()}>
            <Plus aria-hidden />
            New request
          </Link>
        ) : null}
      </div>

      <div className="mt-10">
        <Suspense
          fallback={
            <p className="text-sm text-muted-foreground">Loading requests…</p>
          }
        >
          <FilteredRequests
            searchParams={searchParams}
            canFile={permits(user, "employee")}
          />
        </Suspense>
      </div>
    </main>
  );
}

async function FilteredRequests({
  searchParams,
  canFile,
}: Pick<PageProps<"/requests">, "searchParams"> & { canFile: boolean }) {
  // Requests live in the database and change at runtime: never prerender them.
  await connection();
  const filters = parseRequestFilters(await searchParams);

  return (
    <div className="flex flex-col gap-6">
      <RequestFilters filters={filters} />
      <RequestList filters={filters} canFile={canFile} />
    </div>
  );
}

async function RequestList({
  filters,
  canFile,
}: {
  filters: Filters;
  canFile: boolean;
}) {
  const requests = await listRequests(filters);

  if (requests.length > 0) return <RequestsTable requests={requests} />;
  if (!filters.team && !filters.status)
    return <RequestsEmpty canFile={canFile} />;
  return (
    <p className="rounded-lg border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
      No requests match these filters.{" "}
      <Link href="/requests" className="font-medium text-foreground underline">
        Show all requests
      </Link>
    </p>
  );
}
