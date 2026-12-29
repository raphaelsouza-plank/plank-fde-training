"use client";

import { useActionState } from "react";

/** What a form's action answers: an error, what was saved, and a refused form's fields. */
export type FormActionState = {
  error: string | null;
  saved?: string;
  values?: Record<string, string>;
};

const INITIAL: FormActionState = { error: null };

type Action = (
  state: FormActionState,
  formData: FormData,
) => Promise<FormActionState>;

/**
 * A form's action with its message: the error, or what was saved. A refusal sends the
 * fields back (`values`), so a form starts from what was typed, not from the saved
 * values, after React resets it. Used by the prompt forms and the generated entity
 * pages' form.
 */
export function useFormAction(action: Action) {
  const [state, run] = useActionState(action, INITIAL);
  const message = state.error ? (
    <p role="alert" className="text-sm text-destructive">
      {state.error}
    </p>
  ) : state.saved ? (
    <p role="status" className="text-sm text-muted-foreground">
      {state.saved}
    </p>
  ) : null;
  return { run, message, values: state.values };
}
