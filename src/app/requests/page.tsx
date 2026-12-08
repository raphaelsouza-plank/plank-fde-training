import { Plus } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { RequestsEmpty, RequestsTable } from "@/components/requests-table";
import { buttonVariants } from "@/components/ui/button";
import { pageMetadata } from "@/lib/metadata";
import { listRequests } from "@/lib/requests";

export const metadata = pageMetadata({
  title: "Requests",
  description:
    "Every work request, newest first, with its team, priority and status.",
  path: "/requests",
});

// The heading and button are static; the list is read per request and streams in.
export default function RequestsPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Requests</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Work asked of each team, newest first.
          </p>
        </div>
        <Link href="/requests/new" className={buttonVariants()}>
          <Plus aria-hidden />
          New request
        </Link>
      </div>

      <div className="mt-10">
        <Suspense
          fallback={
            <p className="text-sm text-muted-foreground">Loading requests…</p>
          }
        >
          <RequestList />
        </Suspense>
      </div>
    </main>
  );
}

async function RequestList() {
  // The list lives in server memory and changes at runtime: never prerender it.
  await connection();
  const requests = listRequests();

  return requests.length > 0 ? (
    <RequestsTable requests={requests} />
  ) : (
    <RequestsEmpty />
  );
}
