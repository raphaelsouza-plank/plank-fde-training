"use client";

import { useActionState, useId, useState, type FormEvent } from "react";

import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";

import { addPromptVersion, saveSplit, type PromptFormState } from "./actions";
import { SHARE_FIELD } from "./fields";

const INITIAL: PromptFormState = { error: null };

type Action = (
  state: PromptFormState,
  formData: FormData,
) => Promise<PromptFormState>;

/**
 * A form's action that sends the chat's access key kept for the tab under `key`, and,
 * when the action answers needsKey, a field that asks for it, as the inbox does. A
 * refusal sends the fields back (`values`), so a form starts from what was typed, not
 * from the saved values, after React resets it.
 */
function useKeyedAction(action: Action) {
  const [state, run] = useActionState(
    (previous: PromptFormState, formData: FormData) => {
      formData.set("key", readAccessKey());
      return action(previous, formData);
    },
    INITIAL,
  );
  const [draft, setDraft] = useState("");
  // The answer the key was saved after: that refusal is answered, so its message and
  // field go; a later refusal (a wrong key) is a new answer and shows both again.
  const [savedAfter, setSavedAfter] = useState<PromptFormState | null>(null);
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
        Changing prompts needs the chat&apos;s access key.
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

/** The split form: a whole percent per version, saved together; they must add up to 100. */
export function SplitForm({
  versions,
}: {
  versions: { version: number; share: number }[];
}) {
  const { run, message, keyField, values } = useKeyedAction(saveSplit);
  return (
    <div className="flex flex-col gap-3">
      <form action={run} className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-4">
          {versions.map(({ version, share }) => (
            <label
              key={version}
              className="flex items-center gap-2 text-sm font-medium"
            >
              Version {version}
              <Input
                name={`${SHARE_FIELD}${version}`}
                type="number"
                min={0}
                max={100}
                step={1}
                required
                defaultValue={values?.[`${SHARE_FIELD}${version}`] ?? share}
                className="w-20"
              />
              %
            </label>
          ))}
        </div>
        <PendingButton type="submit" className="w-fit" busyLabel="Saving…">
          Save the split
        </PendingButton>
        {message}
      </form>
      {keyField}
    </div>
  );
}

/** The form that adds a version: its text and a note on what changed; it starts at 0%. */
export function AddVersionForm({ current }: { current: string }) {
  const { run, message, keyField, values } = useKeyedAction(addPromptVersion);
  const textId = useId();
  const noteId = useId();
  return (
    <div className="flex flex-col gap-3">
      <form action={run} className="flex flex-col gap-3">
        <label htmlFor={noteId} className="text-sm font-medium">
          Note
        </label>
        <Input
          id={noteId}
          name="note"
          maxLength={500}
          placeholder="What this version changes"
          defaultValue={values?.note ?? ""}
        />
        <label htmlFor={textId} className="text-sm font-medium">
          Text
        </label>
        <Textarea
          id={textId}
          name="text"
          required
          rows={12}
          defaultValue={values?.text ?? current}
          className="font-mono text-xs"
        />
        <PendingButton type="submit" className="w-fit" busyLabel="Adding…">
          Add a version
        </PendingButton>
        {message}
      </form>
      {keyField}
    </div>
  );
}
