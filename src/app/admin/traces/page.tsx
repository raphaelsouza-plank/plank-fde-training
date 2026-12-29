import { connection } from "next/server";
import { Suspense } from "react";

import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { traceSummary } from "@/lib/tracing";

import { CALLER_CHARACTERS, TracesView } from "./traces-view";

export const metadata = pageMetadata({
  title: "Traces",
  description:
    "Every model call in the last 24 hours: who it was for, its tokens, dollars and time.",
  path: "/admin/traces",
});

/** Hours the page covers. */
const WINDOW_HOURS = 24;

/** The model calls of the last 24 hours, from the traces table. */
export default async function TracesPage() {
  await requireUser("viewer");
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Traces</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Every model call in the last {WINDOW_HOURS} hours. A visitor shows as
        the first {CALLER_CHARACTERS} characters of their id.
      </p>
      <Suspense
        fallback={
          <p className="mt-10 text-sm text-muted-foreground">Loading…</p>
        }
      >
        <Traces />
      </Suspense>
    </main>
  );
}

async function Traces() {
  // The calls change with every request: never prerender them.
  await connection();
  return <TracesView summary={await traceSummary(WINDOW_HOURS)} />;
}
