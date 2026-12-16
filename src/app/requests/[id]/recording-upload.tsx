"use client";

import { FileUpload } from "@/components/file-upload";

import { attachRecording } from "./actions";

/**
 * "Attach a recording" on a request's page: a FileUpload for a video, which says
 * "Reading the recording…" until attachRecording has the timeline and the page
 * refreshes with it, or an error shows.
 */
export function RecordingUpload({ requestId }: { requestId: string }) {
  return (
    <FileUpload
      action={attachRecording.bind(null, requestId)}
      name="recording"
      accept="video/*"
      label="Attach a recording"
      busyLabel="Reading the recording…"
      inputLabel="Recording"
    />
  );
}
