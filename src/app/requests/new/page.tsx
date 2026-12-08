import { Track } from "@/lib/analytics";
import { pageMetadata } from "@/lib/metadata";
import {
  PRIORITIES,
  PRIORITY_LABELS,
  TEAM_LABELS,
  TEAMS,
} from "@/lib/request-model";

import { RequestForm } from "./request-form";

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
