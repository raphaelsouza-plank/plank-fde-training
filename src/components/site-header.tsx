import { Workflow } from "lucide-react";
import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";

/** Top bar on every page: the WorkBot mark linking home, and main navigation. */
export function SiteHeader() {
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between px-6">
        <Link
          href="/"
          className="flex items-center gap-2 font-semibold tracking-tight"
        >
          <Workflow aria-hidden className="size-5" />
          WorkBot
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1">
          <Link
            href="/requests"
            className={buttonVariants({ variant: "ghost" })}
          >
            Requests
          </Link>
          <Link href="/chat" className={buttonVariants({ variant: "ghost" })}>
            Chat
          </Link>
          <Link
            href="/dashboards"
            className={buttonVariants({ variant: "ghost" })}
          >
            Dashboards
          </Link>
          <Link
            href="/policies"
            className={buttonVariants({ variant: "ghost" })}
          >
            Policies
          </Link>
          <Link
            href="/admin/settings"
            className={buttonVariants({ variant: "ghost" })}
          >
            Settings
          </Link>
        </nav>
      </div>
    </header>
  );
}
