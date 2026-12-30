"use client";

import { FileUpload } from "@/components/file-upload";

import { uploadDocuments } from "./actions";

/** A hint for the file picker, MEDIA_TYPES in src/lib/files.ts; the server reads each file's type from its bytes. */
const DOCUMENT_TYPES = ".pdf,.png,.jpg,.jpeg,.webp,.docx,.xlsx";

/** The inbox's upload: up to 10 documents at once. */
export function InboxUpload() {
  return (
    <FileUpload
      action={uploadDocuments}
      name="documents"
      accept={DOCUMENT_TYPES}
      multiple
      label="Upload documents"
      busyLabel="Uploading…"
      inputLabel="Documents"
    />
  );
}
