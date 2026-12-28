import { HeartPulse, MessageSquare, Settings } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { pageMetadata, SITE_DESCRIPTION } from "@/lib/metadata";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  description: SITE_DESCRIPTION,
  path: "/",
});

// The landing page. A server component: it is prerendered at build time and sends no
// JavaScript of its own to the browser.
export default function Home() {
  return (
    <main className="flex flex-1 flex-col">
      <section className="mx-auto flex w-full max-w-5xl flex-col items-start gap-6 px-6 py-24 sm:py-32">
        <p className="rounded-full border border-border px-3 py-1 text-xs font-medium text-muted-foreground">
          Enterprise workflow platform
        </p>
        <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
          The work between your teams, on autopilot.
        </h1>
        <p className="max-w-2xl text-lg text-pretty text-muted-foreground">
          {customer.assistant} is for the work that falls between teams: the
          requests, approvals and hand-offs that usually live in inboxes, chat
          threads and spreadsheets. Describe a process once and{" "}
          {customer.assistant} runs it the same way every time, routing each
          step to the right people, connecting the tools they already use, and
          showing where every request stands and who it is waiting on.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href="/chat" className={buttonVariants({ size: "lg" })}>
            <MessageSquare aria-hidden data-icon="inline-start" />
            Chat
          </Link>
          <Link
            href="/admin/settings"
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            <Settings aria-hidden data-icon="inline-start" />
            Settings
          </Link>
          {/* A plain <a>, not <Link>: /api/health is a JSON endpoint, not a page to
              prefetch or navigate to client-side. */}
          <a
            href="/api/health"
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            <HeartPulse aria-hidden data-icon="inline-start" />
            Health check
          </a>
        </div>
      </section>

      <section
        aria-label="Greeting"
        className="border-t border-border bg-muted/40"
      >
        <p className="mx-auto w-full max-w-5xl px-6 py-24 text-center text-4xl font-semibold tracking-tight sm:text-5xl">
          Hello world
        </p>
      </section>
    </main>
  );
}
