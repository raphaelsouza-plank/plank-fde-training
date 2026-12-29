"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";

import { reconcileNow, syncNow, type SyncState } from "./actions";

const INITIAL: SyncState = { error: null };

/**
 * Sync now: pulls what changed in GitHub into the copy; with `reconcile`, Reconcile
 * now: pulls every issue and drops what GitHub no longer has.
 */
export function SyncButton({ reconcile = false }: { reconcile?: boolean }) {
  const [state, run] = useActionState(
    (): Promise<SyncState> => (reconcile ? reconcileNow : syncNow)(),
    INITIAL,
  );
  return (
    <form action={run} className="flex flex-col gap-1">
      <PendingButton
        variant="outline"
        className="w-fit"
        busyLabel={reconcile ? "Reconciling…" : "Syncing…"}
      >
        {reconcile ? "Reconcile now" : "Sync now"}
      </PendingButton>
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
      {state.pulled !== undefined ? (
        <p role="status" className="text-sm text-muted-foreground">
          Pulled {state.pulled} {state.pulled === 1 ? "issue" : "issues"}
          {state.missed !== undefined
            ? `: ${state.missed} missed, ${state.gone} gone`
            : ""}
          .
        </p>
      ) : null}
    </form>
  );
}
