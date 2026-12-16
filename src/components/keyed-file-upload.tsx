"use client";

import { useId, useState, type ComponentProps, type FormEvent } from "react";

import { FileUpload, type UploadState } from "@/components/file-upload";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";

/** What a keyed upload's action answers: an error, and whether the key is needed. */
export type KeyedUploadState = UploadState & { needsKey?: boolean };

/**
 * A FileUpload for actions that need the chat's access key: its form sends the key kept
 * for the tab (src/lib/access-key.ts) under `key`. When the action answers needsKey, a
 * field asks for the key, as the chat does; once it is saved, choosing the file again
 * sends it. Used for "File it from a document" and the inbox's upload.
 */
export function KeyedFileUpload({
  action,
  keyLabel,
  ...upload
}: Omit<ComponentProps<typeof FileUpload>, "action"> & {
  action: (
    state: KeyedUploadState,
    formData: FormData,
  ) => Promise<KeyedUploadState>;
  /** What the key field says the key is for. */
  keyLabel: string;
}) {
  const [needsKey, setNeedsKey] = useState(false);
  const [draft, setDraft] = useState("");
  // A new upload, without the old error, once the key is saved.
  const [attempt, setAttempt] = useState(0);
  const keyId = useId();

  async function send(
    state: KeyedUploadState,
    formData: FormData,
  ): Promise<KeyedUploadState> {
    formData.set("key", readAccessKey());
    const result = await action(state, formData);
    if (result.needsKey) setNeedsKey(true);
    return result;
  }

  function onSaveKey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = draft.trim();
    if (!key) return;
    saveAccessKey(key);
    setDraft("");
    setNeedsKey(false);
    setAttempt((count) => count + 1);
  }

  return (
    <div className="flex flex-col gap-3">
      <FileUpload key={attempt} action={send} {...upload} />
      {needsKey ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor={keyId} className="text-sm font-medium">
            {keyLabel}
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
