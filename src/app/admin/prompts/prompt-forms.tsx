"use client";

import { useActionState, useId, useState, type FormEvent } from "react";

import { PendingButton } from "@/components/pending-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";

import { addPromptVersion, saveSplit, type PromptFormState } from "./actions";
import { SHARE_FIELD } from "./fields";

/** An answer, and how many saves have succeeded so far. */
type KeyedState = PromptFormState & { saves: number };

const INITIAL: KeyedState = { error: null, saves: 0 };

type Action = (
  state: PromptFormState,
  formData: FormData,
) => Promise<PromptFormState>;

/**
 * A form's action that sends the chat's access key kept for the tab under `key`, and,
 * when the action answers needsKey, a field that asks for it, as the inbox does.
 * `saves` counts the saves that succeeded. A form's fields are controlled, since React
 * resets uncontrolled fields after every action, refusals included, and keyed by `saves`
 * and the saved values, so they keep what was typed after a refusal and start again
 * from the saved values once a save succeeds and the page refreshes.
 */
function useKeyedAction(action: Action) {
  const [state, run] = useActionState(
    async (previous: KeyedState, formData: FormData): Promise<KeyedState> => {
      formData.set("key", readAccessKey());
      const answer = await action(previous, formData);
      return { ...answer, saves: previous.saves + (answer.saved ? 1 : 0) };
    },
    INITIAL,
  );
  const [draft, setDraft] = useState("");
  // The answer the key was saved after: that refusal is answered, so its message and
  // field go; a later refusal (a wrong key) is a new answer and shows both again.
  const [savedAfter, setSavedAfter] = useState<KeyedState | null>(null);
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
  return { run, message, keyField, saves: state.saves };
}

/** The split form: a whole percent per version, saved together; they must add up to 100. */
export function SplitForm({
  versions,
}: {
  versions: { version: number; share: number }[];
}) {
  const { run, message, keyField, saves } = useKeyedAction(saveSplit);
  return (
    <div className="flex flex-col gap-3">
      <form action={run} className="flex flex-col gap-3">
        <ShareFields
          key={`${saves}:${versions.map((v) => `${v.version}=${v.share}`).join(",")}`}
          versions={versions}
        />
        <PendingButton type="submit" className="w-fit" busyLabel="Saving…">
          Save the split
        </PendingButton>
        {message}
      </form>
      {keyField}
    </div>
  );
}

/** Each version's share, starting from the saved split. */
function ShareFields({
  versions,
}: {
  versions: { version: number; share: number }[];
}) {
  const [shares, setShares] = useState(() =>
    versions.map(({ share }) => String(share)),
  );
  return (
    <div className="flex flex-wrap gap-4">
      {versions.map(({ version }, i) => (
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
            value={shares[i]}
            onChange={(event) => setShares(shares.with(i, event.target.value))}
            className="w-20"
          />
          %
        </label>
      ))}
    </div>
  );
}

/** The form that adds a version: its text and a note on what changed; it starts at 0%. */
export function AddVersionForm({ current }: { current: string }) {
  const { run, message, keyField, saves } = useKeyedAction(addPromptVersion);
  return (
    <div className="flex flex-col gap-3">
      <form action={run} className="flex flex-col gap-3">
        <VersionFields key={`${saves}:${current}`} current={current} />
        <PendingButton type="submit" className="w-fit" busyLabel="Adding…">
          Add a version
        </PendingButton>
        {message}
      </form>
      {keyField}
    </div>
  );
}

/** A new version's note, empty, and its text, starting from the newest version's. */
function VersionFields({ current }: { current: string }) {
  const [note, setNote] = useState("");
  const [text, setText] = useState(current);
  const textId = useId();
  const noteId = useId();
  return (
    <>
      <label htmlFor={noteId} className="text-sm font-medium">
        Note
      </label>
      <Input
        id={noteId}
        name="note"
        maxLength={500}
        placeholder="What this version changes"
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      <label htmlFor={textId} className="text-sm font-medium">
        Text
      </label>
      <Textarea
        id={textId}
        name="text"
        required
        rows={12}
        value={text}
        onChange={(event) => setText(event.target.value)}
        className="font-mono text-xs"
      />
    </>
  );
}
