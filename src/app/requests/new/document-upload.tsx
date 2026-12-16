"use client";

import { KeyedFileUpload } from "@/components/keyed-file-upload";

import { submitDocument } from "./actions";

/** The files WorkBot reads whole: the media types in src/lib/extract.ts. */
const DOCUMENT_TYPES = ".pdf,image/png,image/jpeg,image/webp";

/**
 * "File it from a document" on the new-request page: a KeyedFileUpload for one file,
 * which submitDocument reads and files, once the chat's access key is given.
 */
export function DocumentUpload() {
  return (
    <KeyedFileUpload
      action={submitDocument}
      keyLabel="Filing from a document needs the chat's access key."
      name="document"
      accept={DOCUMENT_TYPES}
      label="File it from a document"
      busyLabel="Reading the document…"
      inputLabel="Document"
    />
  );
}
