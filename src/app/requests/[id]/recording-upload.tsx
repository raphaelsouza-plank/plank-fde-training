"use client";

import { useActionState, useRef } from "react";

import { PendingButton } from "@/components/pending-button";

import { attachRecording, type AttachState } from "./actions";

const INITIAL: AttachState = { error: null };

/**
 * "Attach a recording" on a request's page: a hidden file input and a PendingButton that
 * opens it. Choosing a file submits the form at once (requestSubmit, so it goes through
 * the form's action like any submit): the button says "Reading the recording…" until
 * attachRecording has the timeline and the page refreshes with it, or an error shows.
 */
export function RecordingUpload({ requestId }: { requestId: string }) {
  const [state, action] = useActionState(
    attachRecording.bind(null, requestId),
    INITIAL,
  );
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  return (
    <form ref={form} action={action} className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        name="recording"
        accept="video/*"
        hidden
        aria-label="Recording"
        onChange={(event) => {
          if (event.currentTarget.files?.length) form.current?.requestSubmit();
        }}
      />
      <PendingButton
        type="button"
        variant="outline"
        className="w-fit"
        busyLabel="Reading the recording…"
        onClick={() => input.current?.click()}
      >
        Attach a recording
      </PendingButton>
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
