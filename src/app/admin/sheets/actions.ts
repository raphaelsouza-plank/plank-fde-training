"use server";

import { refresh } from "next/cache";

import { type UploadState } from "@/components/file-upload";
import { MAX_FILE_BYTES, XLSX } from "@/lib/files";
import { requireUser } from "@/lib/require-user";
import { SheetError, storeSheet } from "@/lib/sheets";

/**
 * Server Action behind "Upload a sheet", for an agent or above: one Excel workbook
 * under `sheet`, refused unread over its 10 MB, then read and kept (storeSheet), or
 * refused with the reason and nothing stored. No model reads it, so it takes no turns.
 */
export async function uploadSheet(
  _state: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const user = await requireUser("agent");
  const file = formData.get("sheet");
  if (!(file instanceof File) || file.size === 0) {
    return { error: "Choose an Excel workbook (.xlsx)." };
  }
  if (file.size > MAX_FILE_BYTES[XLSX]) {
    return {
      error: `${file.name}: the workbook is over ${MAX_FILE_BYTES[XLSX] / 1024 / 1024} MB.`,
    };
  }
  try {
    await storeSheet({
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
      uploadedBy: user.name,
    });
  } catch (error) {
    if (error instanceof SheetError) {
      return { error: `${file.name}: ${error.message}` };
    }
    throw error;
  }
  refresh();
  return { error: null };
}
