"use client";

import { useState, type FormEvent } from "react";

import { FileUpload } from "@/components/file-upload";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readAccessKey, saveAccessKey } from "@/lib/access-key";

import { submitDocument, type DocumentUploadState } from "./actions";

/** The files WorkBot reads whole: the media types in src/lib/extract.ts. */
const DOCUMENT_TYPES = ".pdf,image/png,image/jpeg,image/webp";

/**
 * "File it from a document" on the new-request page: a FileUpload whose form sends the
 * chat's access key, kept for the tab (src/lib/access-key.ts), with the file to
 * submitDocument. When the action answers needsKey, a field asks for the key, as the
 * chat does; once it is saved, choosing the file again files it.
 */
export function DocumentUpload() {
  const [needsKey, setNeedsKey] = useState(false);
  const [draft, setDraft] = useState("");
  // A new upload, without the old error, once the key is saved.
  const [attempt, setAttempt] = useState(0);

  async function action(
    state: DocumentUploadState,
    formData: FormData,
  ): Promise<DocumentUploadState> {
    formData.set("key", readAccessKey());
    const result = await submitDocument(state, formData);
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
      <FileUpload
        key={attempt}
        action={action}
        name="document"
        accept={DOCUMENT_TYPES}
        label="File it from a document"
        busyLabel="Reading the document…"
        inputLabel="Document"
      />
      {needsKey ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor="document-key" className="text-sm font-medium">
            Filing from a document needs the chat&apos;s access key.
          </label>
          <div className="flex gap-2">
            <Input
              id="document-key"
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
