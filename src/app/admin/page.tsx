import { connection } from "next/server";
import { Suspense } from "react";

import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { countRequestsByStatus, listRequests } from "@/lib/requests";

import { LATEST_COUNT, Overview } from "./overview";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  title: "Admin",
  description: `Manage ${customer.assistant}: how many requests are in each status, and the latest ones.`,
  path: "/admin",
});

// The heading is static; the counts and latest requests are read per request.
export default async function AdminPage() {
  const user = await requireUser("viewer");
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
          <LiveOverview canFile={permits(user, "employee")} />
        </Suspense>
      </div>
    </main>
  );
}

async function LiveOverview({ canFile }: { canFile: boolean }) {
  // Requests live in the database and change at runtime: never prerender them.
  await connection();

  const [counts, requests] = await Promise.all([
    countRequestsByStatus(),
    listRequests(),
  ]);

  return (
    <Overview
      counts={counts}
      latest={requests.slice(0, LATEST_COUNT)}
      canFile={canFile}
    />
  );
}
