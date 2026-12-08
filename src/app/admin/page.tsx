import { connection } from "next/server";
import { Suspense } from "react";

import { pageMetadata } from "@/lib/metadata";
import { countRequestsByStatus, listRequests } from "@/lib/requests";

import { LATEST_COUNT, Overview } from "./overview";

export const metadata = pageMetadata({
  title: "Admin",
  description:
    "Manage WorkBot: how many requests are in each status, and the latest ones.",
  path: "/admin",
});

// The heading is static; the counts and latest requests are read per request.
export default function AdminPage() {
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Requests by status, and the latest {LATEST_COUNT}.
      </p>

      <div className="mt-8">
        <Suspense
          fallback={
            <p className="text-sm text-muted-foreground">Loading overview…</p>
          }
        >
          <LiveOverview />
        </Suspense>
      </div>
    </main>
  );
}

async function LiveOverview() {
  // Requests live in server memory and change at runtime: never prerender them.
  await connection();

  return (
    <Overview
      counts={countRequestsByStatus()}
      latest={listRequests().slice(0, LATEST_COUNT)}
    />
  );
}
