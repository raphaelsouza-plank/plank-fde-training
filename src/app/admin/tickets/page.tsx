import { connection } from "next/server";
import { Suspense } from "react";

import { cacheSummary } from "@/lib/cache";
import { config } from "@/lib/config";
import { pageMetadata } from "@/lib/metadata";
import { lastSync, listTickets } from "@/lib/tickets";

import { CacheCard } from "./cache-card";
import { SyncButton } from "./sync-button";
import { TicketsView } from "./tickets-view";

export const metadata = pageMetadata({
  title: "Tickets",
  description:
    "WorkBot's copy of the customer's tickets, when it was last pulled, a button that pulls now, and how the page cache did.",
  path: "/admin/tickets",
});

/** Every source's tickets, the customer's GitHub issues and WorkBot's requests, that the assistant searches. */
export default function TicketsPage() {
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Tickets</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        The tickets the assistant searches: WorkBot&apos;s copy of the
        customer&apos;s GitHub issues, which it pulls every 15 minutes, and
        WorkBot&apos;s own requests, each with its team.
      </p>
      <div className="mt-6">
        <SyncButton />
      </div>
      <Suspense fallback={null}>
        <Cache />
      </Suspense>
      <Suspense
        fallback={
          <p className="mt-10 text-sm text-muted-foreground">Loading…</p>
        }
      >
        <Tickets />
      </Suspense>
    </main>
  );
}

async function Tickets() {
  // The copy changes with every pull: never prerender it.
  await connection();
  // Every source's tickets; the last pull only when a repository is set up.
  const github = config.github;
  const [tickets, sync] = await Promise.all([
    listTickets(),
    github ? lastSync(github) : null,
  ]);
  return <TicketsView tickets={tickets} sync={sync} />;
}

async function Cache() {
  // Reads go on all the time: never prerender it.
  await connection();
  return <CacheCard summary={await cacheSummary()} />;
}
