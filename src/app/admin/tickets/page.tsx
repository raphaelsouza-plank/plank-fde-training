import { connection } from "next/server";
import { Suspense } from "react";

import { cacheSummary } from "@/lib/cache";
import { config } from "@/lib/config";
import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { lastSync, listTickets, syncSummary } from "@/lib/tickets";

import { CacheCard } from "./cache-card";
import { SyncButton } from "./sync-button";
import { SyncCard } from "./sync-card";
import { TicketsView } from "./tickets-view";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  title: "Tickets",
  description: `${customer.assistant}'s copy of the customer's tickets, when it was last pulled, buttons that pull and reconcile now, how fresh the copy is and how the page cache did.`,
  path: "/admin/tickets",
});

/** Every source's tickets, the customer's GitHub issues and WorkBot's requests, that the assistant searches. */
export default async function TicketsPage() {
  const user = await requireUser("viewer");
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Tickets</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        The tickets the assistant searches: {customer.assistant}&apos;s copy of
        the customer&apos;s GitHub issues, which GitHub&apos;s webhook updates
        as they change, a pull checks every 15 minutes and a full reconciliation
        checks every night, and {customer.assistant}&apos;s own requests, each
        with its team.
      </p>
      {permits(user, "employee") ? (
        <div className="mt-6 flex flex-wrap gap-4">
          <SyncButton />
          <SyncButton reconcile />
        </div>
      ) : null}
      <Suspense fallback={null}>
        <Freshness />
      </Suspense>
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

async function Freshness() {
  // Every change moves the lags: never prerender it.
  await connection();
  return <SyncCard summary={await syncSummary()} />;
}
