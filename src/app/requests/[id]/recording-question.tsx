"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";

import { askAboutRecording, type AskState } from "./actions";

const INITIAL: AskState = { question: "", answer: null, error: null };

/**
 * The question box under a recording's timeline: asks askAboutRecording, which answers
 * from WorkBot's notes on the frames with the time, and shows the question and answer.
 */
export function RecordingQuestion({ recordingId }: { recordingId: string }) {
  const [state, action] = useActionState(
    askAboutRecording.bind(null, recordingId),
    INITIAL,
  );

  return (
    <div className="flex flex-col gap-2">
      <form action={action} className="flex gap-2">
        <Input
          name="question"
          aria-label="Ask about this recording"
          placeholder="Ask about this recording"
          defaultValue={state.error ? state.question : ""}
          maxLength={500}
          required
        />
        <PendingButton type="submit" busyLabel="Thinking…">
          Ask
        </PendingButton>
      </form>
      {state.answer ? (
        <div className="rounded-lg bg-muted px-3 py-2 text-sm">
          <p className="font-medium">{state.question}</p>
          <p className="mt-1">{state.answer}</p>
        </div>
      ) : null}
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
