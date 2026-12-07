import { pageMetadata } from "@/lib/metadata";
import { PRIORITIES, TEAMS } from "@/lib/requests";

import { RequestForm } from "./request-form";

export const metadata = pageMetadata({
  title: "New request",
  description:
    "Ask another team for work: describe it, pick the team and set a priority.",
  path: "/requests/new",
});

/** "engineering" → "Engineering" */
function toOption(value: string) {
  return { value, label: value.charAt(0).toUpperCase() + value.slice(1) };
}

export default function NewRequestPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">New request</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Describe the work, pick the team that should do it and set a priority.
      </p>

      <div className="mt-10">
        <RequestForm
          teams={TEAMS.map(toOption)}
          priorities={PRIORITIES.map(toOption)}
        />
      </div>
    </main>
  );
}
