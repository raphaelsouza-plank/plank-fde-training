import { connection } from "next/server";
import { Suspense } from "react";

import { comparison, fleet, scoreboard } from "@/lib/eval-board";
import { EvalError } from "@/lib/eval-cases";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { failovers } from "@/lib/tracing";

import { EvalsView, type Section } from "./evals-view";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  title: "Evals",
  description:
    "Every recorded eval run per task with its margin, the day's model fallbacks, the framework comparison and the fleet's numbers.",
  path: "/admin/evals",
});

/** Hours of fallbacks the page covers. */
const WINDOW_HOURS = 24;

/** The recorded eval runs and what surrounds them. */
export default async function EvalsPage() {
  await requireUser("viewer");
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Evals</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        How {customer.assistant} scores on its eval cases over time, and what
        else moved today.
      </p>
      <Suspense
        fallback={
          <p className="mt-10 text-sm text-muted-foreground">Loading…</p>
        }
      >
        <Evals />
      </Suspense>
    </main>
  );
}

/**
 * A section's data, or the message of the check its file failed (an EvalError, which
 * names the file and the line): one bad file never hides the others. Any other error,
 * such as the database's, fails the page as on every admin page, its message unshown.
 */
async function section<T>(read: Promise<T>): Promise<Section<T>> {
  try {
    return { value: await read };
  } catch (error) {
    if (error instanceof EvalError) return { error: error.message };
    throw error;
  }
}

async function Evals() {
  // The files and the traces change between requests: never prerender them.
  await connection();
  const [runs, fallbacks, frameworks, numbers] = await Promise.all([
    section(scoreboard()),
    section(failovers(WINDOW_HOURS)),
    section(comparison()),
    section(fleet()),
  ]);
  return (
    <EvalsView
      data={{
        runs,
        failovers: fallbacks,
        comparison: frameworks,
        fleet: numbers,
      }}
    />
  );
}
