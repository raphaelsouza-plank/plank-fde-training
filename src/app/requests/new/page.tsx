import { Track } from "@/lib/analytics";
import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { TEAM_LABELS, TEAMS } from "@/lib/requests";
import { PRIORITIES, PRIORITY_LABELS } from "@/lib/request-model";

import { DocumentUpload } from "./document-upload";
import { RequestForm } from "./request-form";
import { customer } from "@/lib/customer";

/** Filing from a document waits for 2 model calls: classify, then extract. */
export const maxDuration = 120;

export const metadata = pageMetadata({
  title: "New request",
  description:
    "Ask another team for work: describe it, pick the team and set a priority.",
  path: "/requests/new",
});

export default async function NewRequestPage() {
  const user = await requireUser("viewer");
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-16">
      <Track path="/requests/new" />
      <h1 className="text-2xl font-semibold tracking-tight">New request</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Describe the work, pick the team that should do it and set a priority.
      </p>

      {permits(user, "employee") ? (
        <>
          <section
            aria-labelledby="from-document"
            className="mt-8 rounded-lg border border-border p-4"
          >
            <h2 id="from-document" className="font-medium">
              Have an invoice, an email or a letter?
            </h2>
            <p className="mt-1 mb-3 text-sm text-muted-foreground">
              Give {customer.assistant} a PDF, a picture, a Word document or an
              Excel workbook of it, and it files the request for you, with what
              it read under Documents.
            </p>
            <DocumentUpload />
          </section>

          <div className="mt-10">
            <RequestForm
              teams={TEAMS.map((value) => ({
                value,
                label: TEAM_LABELS[value],
              }))}
              priorities={PRIORITIES.map((value) => ({
                value,
                label: PRIORITY_LABELS[value],
              }))}
            />
          </div>
        </>
      ) : (
        <p className="mt-8 text-sm text-muted-foreground">
          Filing a request needs the employee role or above; you are signed in
          as a {user.role}.
        </p>
      )}
    </main>
  );
}
