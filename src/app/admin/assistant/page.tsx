import { Suspense } from "react";

import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";

import { ConsoleAssistant } from "./console-assistant";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  title: "Assistant",
  description: `Ask ${customer.assistant} about policies or for a calculation without leaving the console.`,
  path: "/admin/assistant",
});

/**
 * The console's assistant: WorkBot's chat in a fixed-height panel. Its conversation is
 * its own and starts fresh on each visit; the public chat's are on /chat.
 */
export default async function AssistantPage() {
  await requireUser("viewer");
  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Assistant</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Ask {customer.assistant} about a policy, or for a calculation, without
        leaving the console. This conversation starts fresh each visit.
      </p>
      <div className="mt-6">
        <Suspense
          fallback={
            <p className="text-sm text-muted-foreground">Loading the chat…</p>
          }
        >
          <ConsoleAssistant assistant={customer.assistant} />
        </Suspense>
      </div>
    </main>
  );
}
