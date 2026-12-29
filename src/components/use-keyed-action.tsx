"use client";

import { useActionState, useId, useState, type FormEvent } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";

/** What a keyed form's action answers: an error, whether the key is needed, what was saved, and a refused form's fields. */
export type KeyedFormState = {
  error: string | null;
  needsKey?: boolean;
  saved?: string;
  values?: Record<string, string>;
};

const INITIAL: KeyedFormState = { error: null };

type Action = (
  state: KeyedFormState,
  formData: FormData,
) => Promise<KeyedFormState>;

/**
 * A form's action that sends the chat's access key kept for the tab under `key`, and,
 * when the action answers needsKey, a field that asks for it, as the inbox does. A
 * refusal sends the fields back (`values`), so a form starts from what was typed, not
 * from the saved values, after React resets it. `needs` labels the key's field ("Adding a
 * vendor needs the chat's access key."). Used by the prompt forms and the generated
 * entity pages' form.
 */
export function useKeyedAction(action: Action, needs: string) {
  const [state, run] = useActionState(
    (previous: KeyedFormState, formData: FormData) => {
      formData.set("key", readAccessKey());
      return action(previous, formData);
    },
    INITIAL,
  );
  const [draft, setDraft] = useState("");
  // The answer the key was saved after: that refusal is answered, so its message and
  // field go; a later refusal (a wrong key) is a new answer and shows both again.
  const [savedAfter, setSavedAfter] = useState<KeyedFormState | null>(null);
  const keyId = useId();

  function onSaveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = draft.trim();
    if (!key) return;
    saveAccessKey(key);
    setDraft("");
    setSavedAfter(state);
  }

  const keyShown = state.needsKey && savedAfter !== state;
  const message =
    state.error && !(state.needsKey && savedAfter === state) ? (
      <p role="alert" className="text-sm text-destructive">
        {state.error}
      </p>
    ) : state.saved ? (
      <p role="status" className="text-sm text-muted-foreground">
        {state.saved}
      </p>
    ) : null;
  const keyField = keyShown ? (
    <form onSubmit={onSaveKey} className="flex flex-col gap-2">
      <label htmlFor={keyId} className="text-sm font-medium">
        {needs}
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
  ) : null;
  return { run, message, keyField, values: state.values };
}
