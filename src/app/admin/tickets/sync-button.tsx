"use client";

import { useActionState, useId, useState, type FormEvent } from "react";

import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";

import { syncNow, type SyncState } from "./actions";

const INITIAL: SyncState = { error: null };

/**
 * Sync now: pulls what changed in GitHub into the copy. It sends the chat's access key
 * kept for the tab, and asks for it, as "Run the reminders now" does, when the action
 * needs it.
 */
export function SyncButton() {
  const [state, run] = useActionState(
    (): Promise<SyncState> => syncNow(readAccessKey()),
    INITIAL,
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
        <PendingButton variant="outline" className="w-fit" busyLabel="Syncing…">
          Sync now
        </PendingButton>
        {state.error && !(state.needsKey && saved > 0) ? (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        ) : null}
        {state.pulled !== undefined ? (
          <p role="status" className="text-sm text-muted-foreground">
            Pulled {state.pulled} {state.pulled === 1 ? "issue" : "issues"}.
          </p>
        ) : null}
      </form>
      {needsKey ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor={keyId} className="text-sm font-medium">
            Syncing the tickets needs the chat&apos;s access key.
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
