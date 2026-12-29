"use server";

import { requireUser } from "@/lib/require-user";
import { refresh } from "next/cache";

import { reconcileTickets, syncTickets } from "@/lib/github";

/**
 * What Sync now and Reconcile now show: an error, how many issues came and, after a
 * reconciliation, how many the copy had missed and how many were gone.
 */
export type SyncState = {
  error: string | null;
  pulled?: number;
  missed?: number;
  gone?: number;
};

/**
 * Server Action behind Sync now: pulls what changed in GitHub into the copy, then
 * refreshes the page. A failed pull leaves the copy as it was. For an employee or above;
 * it calls no model, so it takes no turn of the hourly budget.
 */
export async function syncNow(): Promise<SyncState> {
  await requireUser("employee");
  return pullInto("syncNow", syncTickets);
}

/**
 * Server Action behind Reconcile now: pulls every issue, open and closed, drops the rows
 * GitHub no longer has, and says how many were missed and gone.
 */
export async function reconcileNow(): Promise<SyncState> {
  await requireUser("employee");
  return pullInto("reconcileNow", reconcileTickets);
}

/** Runs `pull`, and answers with its counts or a plain error. */
async function pullInto(
  name: string,
  pull: () => Promise<
    { pulled: number; missed?: number; gone?: number } | { skipped: true }
  >,
): Promise<SyncState> {
  let result: Awaited<ReturnType<typeof pull>>;
  try {
    result = await pull();
  } catch (error) {
    console.error(`${name}: ${error instanceof Error ? error.message : error}`);
    return {
      error:
        "The pull failed: GitHub couldn't be reached or refused the token. The copy is unchanged.",
    };
  }
  if ("skipped" in result) {
    return {
      error: "No ticketing system is set up: set GITHUB_TOKEN and GITHUB_REPO.",
    };
  }
  refresh();
  return { error: null, ...result };
}
