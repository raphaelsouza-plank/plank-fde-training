"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";

import { review, runReminders, type ReviewState } from "./actions";

const INITIAL: ReviewState = { error: null };

/** Approve and Reject on a document that waits for review; the run does the rest. */
export function ReviewButtons({ id }: { id: string }) {
  const [approveState, approve] = useActionState(
    () => review(id, "approved"),
    INITIAL,
  );
  const [rejectState, reject] = useActionState(
    () => review(id, "rejected"),
    INITIAL,
  );
  const error = approveState.error ?? rejectState.error;

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <form action={approve}>
          <PendingButton size="sm" busyLabel="Approving…">
            Approve
          </PendingButton>
        </form>
        <form action={reject}>
          <PendingButton size="sm" variant="outline" busyLabel="Rejecting…">
            Reject
          </PendingButton>
        </form>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** "Run the reminders now", as they run every morning. */
export function RemindersButton() {
  const [state, run] = useActionState(() => runReminders(), INITIAL);

  return (
    <form action={run} className="flex flex-col gap-1">
      <PendingButton variant="outline" className="w-fit" busyLabel="Starting…">
        Run the reminders now
      </PendingButton>
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
