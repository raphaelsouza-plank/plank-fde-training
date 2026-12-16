"use client";

import { useActionState, useId, useState, type FormEvent } from "react";

import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";

import {
  review,
  runReminders,
  type RemindersState,
  type ReviewState,
} from "./actions";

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

/**
 * "Run the reminders now", as they run every morning. It sends the chat's access key
 * kept for the tab, and asks for it, as the upload does, when the action needs it.
 */
export function RemindersButton() {
  const [state, run] = useActionState(
    (): Promise<RemindersState> => runReminders(readAccessKey()),
    INITIAL as RemindersState,
  );
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState(0);
  const keyId = useId();

  function onSaveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = draft.trim();
    if (!key) return;
    saveAccessKey(key);
    setDraft("");
    setSaved((count) => count + 1);
  }

  const needsKey = state.needsKey && saved === 0;
  return (
    <div className="flex flex-col gap-2">
      <form action={run} className="flex flex-col gap-1">
        <PendingButton
          variant="outline"
          className="w-fit"
          busyLabel="Starting…"
        >
          Run the reminders now
        </PendingButton>
        {state.error && !(state.needsKey && saved > 0) ? (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        ) : null}
      </form>
      {needsKey ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor={keyId} className="text-sm font-medium">
            Running the reminders needs the chat&apos;s access key.
          </label>
          <div className="flex gap-2">
            <Input
              id={keyId}
              type="password"
              autoComplete="off"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button type="submit">Save key</Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
