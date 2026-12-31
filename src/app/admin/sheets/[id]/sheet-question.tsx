"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";

import { askSheet, type QuestionState } from "./actions";
import { SheetAnswerView } from "./sheet-answer";

const INITIAL: QuestionState = { question: "", answer: null, error: null };

/** The question box on a sheet's page, and the answer with every query beneath it. */
export function SheetQuestion({
  sheetId,
  maxLength,
}: {
  sheetId: string;
  /** The longest question the action takes. */
  maxLength: number;
}) {
  const [state, action] = useActionState(askSheet, INITIAL);

  return (
    <div className="flex flex-col gap-4">
      <form action={action} className="flex gap-2">
        <input type="hidden" name="sheet" value={sheetId} />
        <Input
          name="question"
          aria-label="Ask about this sheet"
          placeholder="Ask about this sheet, such as how many units sold"
          defaultValue={state.question}
          maxLength={maxLength}
          required
        />
        <PendingButton type="submit" busyLabel="Thinking…">
          Ask
        </PendingButton>
      </form>
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
      {state.answer ? <SheetAnswerView answer={state.answer} /> : null}
    </div>
  );
}
