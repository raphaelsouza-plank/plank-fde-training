"use client";

import { FileUpload } from "@/components/file-upload";

import { uploadSheet } from "./actions";

/** The sheets page's upload: one Excel workbook. */
export function SheetUpload() {
  return (
    <FileUpload
      action={uploadSheet}
      name="sheet"
      accept=".xlsx"
      label="Upload a sheet"
      busyLabel="Reading…"
      inputLabel="Sheet"
    />
  );
}
