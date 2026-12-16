import { FileUpload } from "@/components/file-upload";
import { Track } from "@/lib/analytics";
import { pageMetadata } from "@/lib/metadata";
import {
  PRIORITIES,
  PRIORITY_LABELS,
  TEAM_LABELS,
  TEAMS,
} from "@/lib/request-model";

import { submitDocument } from "./actions";
import { RequestForm } from "./request-form";

/** Filing from a document waits for 2 model calls: classify, then extract. */
export const maxDuration = 120;

/** The files WorkBot reads whole: the media types in src/lib/extract.ts. */
const DOCUMENT_TYPES = ".pdf,image/png,image/jpeg,image/webp";

export const metadata = pageMetadata({
  title: "New request",
  description:
    "Ask another team for work: describe it, pick the team and set a priority.",
  path: "/requests/new",
});

export default function NewRequestPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-16">
      <Track path="/requests/new" />
      <h1 className="text-2xl font-semibold tracking-tight">New request</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Describe the work, pick the team that should do it and set a priority.
      </p>

      <section
        aria-labelledby="from-document"
        className="mt-8 rounded-lg border border-border p-4"
      >
        <h2 id="from-document" className="font-medium">
          Have an invoice, an email or a letter?
        </h2>
        <p className="mt-1 mb-3 text-sm text-muted-foreground">
          Give WorkBot a PDF or a picture of it, and it files the request for
          you, with what it read under Documents.
        </p>
        <FileUpload
          action={submitDocument}
          name="document"
          accept={DOCUMENT_TYPES}
          label="File it from a document"
          busyLabel="Reading the document…"
          inputLabel="Document"
        />
      </section>

      <div className="mt-10">
        <RequestForm
          teams={TEAMS.map((value) => ({ value, label: TEAM_LABELS[value] }))}
          priorities={PRIORITIES.map((value) => ({
            value,
            label: PRIORITY_LABELS[value],
          }))}
        />
      </div>
    </main>
  );
}
