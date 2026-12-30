import { connection } from "next/server";
import { Suspense } from "react";

import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { SYSTEM_PROMPT_NAME, versions } from "@/lib/prompts";
import { SYSTEM_PROMPT } from "@/lib/system-prompt";

import { AddVersionForm, SplitForm } from "./prompt-forms";
import { PromptsView } from "./prompts-view";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  title: "Prompts",
  description: `The versions of ${customer.assistant}'s system prompt, each one's share of the chats, and a new version to try.`,
  path: "/admin/prompts",
});

/** WorkBot's system prompt: its versions, the split of the traffic, and a new version. */
export default async function PromptsPage() {
  const user = await requireUser("viewer");
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Prompts</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        The versions of <code>{SYSTEM_PROMPT_NAME}</code>. Each visitor gets the
        same version while the split stays; a chat keeps the version it started
        with. A new version starts with no traffic. /admin/traces shows each
        version&apos;s calls, cost and latency.
      </p>
      <Suspense
        fallback={
          <p className="mt-10 text-sm text-muted-foreground">Loading…</p>
        }
      >
        <Prompts canEdit={permits(user, "admin")} />
      </Suspense>
    </main>
  );
}

/** The versions; the split and add forms only for an admin, whom their actions require. */
async function Prompts({ canEdit }: { canEdit: boolean }) {
  // The versions change with every save: never prerender them.
  await connection();
  // Version 1 is the code's prompt, seeded here before the first chat too.
  const all = await versions(SYSTEM_PROMPT_NAME, SYSTEM_PROMPT);
  return (
    <>
      <PromptsView versions={all} />
      {canEdit ? <PromptForms all={all} /> : null}
    </>
  );
}

function PromptForms({ all }: { all: Awaited<ReturnType<typeof versions>> }) {
  return (
    <>
      <section aria-labelledby="split-heading" className="mt-10">
        <h2 id="split-heading" className="text-lg font-medium">
          Split
        </h2>
        <p className="mt-1 mb-3 text-sm text-muted-foreground">
          Whole percents that add up to 100. Saving 100 on version 1 rolls every
          new chat back to it.
        </p>
        <SplitForm versions={all} />
      </section>
      <section aria-labelledby="add-heading" className="mt-10">
        <h2 id="add-heading" className="text-lg font-medium">
          Add a version
        </h2>
        <p className="mt-1 mb-3 text-sm text-muted-foreground">
          Starts from the newest version&apos;s text, with no traffic.
        </p>
        <AddVersionForm current={all.at(-1)!.text} />
      </section>
    </>
  );
}
