import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";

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
          WorkBot turns the requests, approvals and hand-offs that live in
          inboxes and spreadsheets into workflows that run themselves, and shows
          you where every one of them stands.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link href="#features" className={buttonVariants({ size: "lg" })}>
            See what it does
            <ArrowRight aria-hidden data-icon="inline-end" />
          </Link>
          <Link
            href="/settings"
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            View deployment
          </Link>
        </div>
      </section>
    </main>
  );
}
