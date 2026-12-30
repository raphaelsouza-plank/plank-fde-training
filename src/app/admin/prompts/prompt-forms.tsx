"use client";

import { useId } from "react";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useFormAction } from "@/components/use-form-action";

import { addPromptVersion, saveSplit } from "./actions";
import { SHARE_FIELD } from "./fields";

/** The split form: a whole percent per version, saved together; they must add up to 100. */
export function SplitForm({
  versions,
}: {
  versions: { version: number; share: number }[];
}) {
  const { run, message, values } = useFormAction(saveSplit);
  return (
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
  );
}

/** The form that adds a version: its text and a note on what changed; it starts at 0%. */
export function AddVersionForm({ current }: { current: string }) {
  const { run, message, values } = useFormAction(addPromptVersion);
  const textId = useId();
  const noteId = useId();
  return (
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
  );
}
