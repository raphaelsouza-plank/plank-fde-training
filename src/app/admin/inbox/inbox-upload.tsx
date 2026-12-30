"use client";

import { FileUpload } from "@/components/file-upload";

import { uploadDocuments } from "./actions";

/** The files WorkBot reads whole: the media types in src/lib/extract.ts. */
const DOCUMENT_TYPES = ".pdf,image/png,image/jpeg,image/webp";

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
