"use client";

import { FileUpload } from "@/components/file-upload";

import { submitDocument } from "./actions";

/** The files WorkBot reads whole: the media types in src/lib/extract.ts. */
const DOCUMENT_TYPES = ".pdf,image/png,image/jpeg,image/webp";

/**
 * "File it from a document" on the new-request page: a FileUpload for one file, which
 * submitDocument reads and files.
 */
export function DocumentUpload() {
  return (
    <FileUpload
      action={submitDocument}
      name="document"
      accept={DOCUMENT_TYPES}
      label="File it from a document"
      busyLabel="Reading the document…"
      inputLabel="Document"
    />
  );
}
