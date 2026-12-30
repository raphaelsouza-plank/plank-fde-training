"use client";

import { FileUpload } from "@/components/file-upload";

import { submitDocument } from "./actions";

/** A hint for the file picker, MEDIA_TYPES in src/lib/files.ts; the server reads each file's type from its bytes. */
const DOCUMENT_TYPES = ".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx";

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
