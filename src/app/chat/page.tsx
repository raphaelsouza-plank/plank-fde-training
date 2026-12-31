import { Suspense } from "react";

import { Conversations } from "@/components/conversations";
import { pageMetadata } from "@/lib/metadata";
import { customer } from "@/lib/customer";
import { DEFAULTS, resolve } from "@/lib/settings";

import { continueOnPhone } from "./actions";

/** The number SMS and WhatsApp reach the assistant at, from the customer's settings. */
const PHONE = resolve(DEFAULTS, customer.settings, { routes: null }).phone;

export const metadata = pageMetadata({
  title: "Chat",
  description: `Ask ${customer.assistant} about company policies, or for a calculation, and watch it work.`,
  path: "/chat",
});

/**
 * The chat. Its conversations live in the browser, so the prerendered page holds only
 * this shell; Conversations renders after it loads (see its use of io()).
 */
export default function ChatPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Chat</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Ask {customer.assistant} about company policies, or for a calculation.
      </p>
      <div className="mt-6">
        <Suspense
          fallback={
            <p className="text-sm text-muted-foreground">Loading the chat…</p>
          }
        >
          <Conversations
            assistant={customer.assistant}
            link={continueOnPhone}
            phone={PHONE}
          />
        </Suspense>
      </div>
    </main>
  );
}
