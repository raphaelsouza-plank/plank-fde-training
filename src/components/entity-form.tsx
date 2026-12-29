"use client";

import { useActionState, useId, useState, type FormEvent } from "react";

import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";
import { type FormField } from "@/lib/entity-model";
import { type EntityFormState } from "@/lib/entities";

const INITIAL: EntityFormState = { error: null };

const INPUT_TYPE = { text: "text", email: "email", number: "number" } as const;

/**
 * A generated admin page's "Add" form: an input per field (a checkbox for a boolean),
 * sent to `action` with the chat's access key kept for the tab. When the action answers
 * that the key is needed, a field asks for it, as the other admin forms do. A refused
 * form starts from what was typed, and its message says why.
 */
export function EntityForm({
  fields,
  action,
  noun,
}: {
  fields: readonly FormField[];
  action: (
    state: EntityFormState,
    formData: FormData,
  ) => Promise<EntityFormState>;
  /** The record, in lower case ("vendor"). */
  noun: string;
}) {
  const [state, run] = useActionState(
    (previous: EntityFormState, formData: FormData) => {
      formData.set("key", readAccessKey());
      return action(previous, formData);
    },
    INITIAL,
  );
  const [draft, setDraft] = useState("");
  // The answer the key was saved after: its prompt is answered; a later refusal asks again.
  const [savedAfter, setSavedAfter] = useState<EntityFormState | null>(null);
  const id = useId();

  function onSaveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = draft.trim();
    if (!key) return;
    saveAccessKey(key);
    setDraft("");
    setSavedAfter(state);
  }

  const answered = state.needsKey && savedAfter === state;
  return (
    <div className="mt-6 flex flex-col gap-3">
      <form action={run} className="flex max-w-md flex-col gap-3">
        {fields.map((field) =>
          field.type === "boolean" ? (
            <label
              key={field.name}
              className="flex items-center gap-2 text-sm font-medium"
            >
              <input
                type="checkbox"
                name={field.name}
                defaultChecked={state.values?.[field.name] === "on"}
              />
              {field.label}
            </label>
          ) : (
            <div key={field.name} className="flex flex-col gap-1">
              <label
                htmlFor={`${id}-${field.name}`}
                className="text-sm font-medium"
              >
                {field.label}
                {field.required ? "" : " (optional)"}
              </label>
              <Input
                id={`${id}-${field.name}`}
                name={field.name}
                type={INPUT_TYPE[field.type]}
                step={field.type === "number" ? "any" : undefined}
                maxLength={field.max}
                required={field.required}
                defaultValue={state.values?.[field.name] ?? ""}
              />
            </div>
          ),
        )}
        <PendingButton className="w-fit" busyLabel="Adding…">
          Add the {noun}
        </PendingButton>
        {state.error && !answered ? (
          <p role="alert" className="text-sm text-destructive">
            {state.error}
          </p>
        ) : state.saved ? (
          <p role="status" className="text-sm text-muted-foreground">
            {state.saved}
          </p>
        ) : null}
      </form>
      {state.needsKey && !answered ? (
        <form onSubmit={onSaveKey} className="flex max-w-md flex-col gap-2">
          <label htmlFor={`${id}-key`} className="text-sm font-medium">
            Adding a {noun} needs the chat&apos;s access key.
          </label>
          <div className="flex gap-2">
            <Input
              id={`${id}-key`}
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
