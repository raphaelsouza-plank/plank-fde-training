"use client";

import { KeyedFileUpload } from "@/components/keyed-file-upload";

import { uploadDocuments } from "./actions";

/** The files WorkBot reads whole: the media types in src/lib/extract.ts. */
const DOCUMENT_TYPES = ".pdf,image/png,image/jpeg,image/webp";

/** The inbox's upload: up to 10 documents at once, once the chat's key is given. */
export function InboxUpload() {
  return (
    <KeyedFileUpload
      action={uploadDocuments}
      keyLabel="Uploading documents needs the chat's access key."
      name="documents"
      accept={DOCUMENT_TYPES}
      multiple
      label="Upload documents"
      busyLabel="Uploading…"
      inputLabel="Documents"
    />
  );
}
