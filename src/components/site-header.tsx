import { Workflow } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";

import { HeaderLink } from "@/components/header-link";
import { HeaderUser } from "@/components/header-user";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { customer } from "@/lib/customer";

/** The main navigation, in order. */
const LINKS = [
  { href: "/requests", label: "Requests" },
  { href: "/chat", label: "Chat" },
  { href: "/dashboards", label: "Dashboards" },
  { href: "/policies", label: "Policies" },
  { href: "/admin/settings", label: "Settings" },
];

const linkClass = cn(
  buttonVariants({ variant: "ghost" }),
  "aria-[current=page]:bg-muted aria-[current=page]:text-foreground",
);

/** Top bar on every page: the WorkBot mark linking home, main navigation, and who is signed in. */
export function SiteHeader() {
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between px-6">
        <Link
          href="/"
          className="flex items-center gap-2 font-semibold tracking-tight"
        >
          <Workflow aria-hidden className="size-5" />
          {customer.assistant}
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1">
          {/* usePathname suspends under dynamic segments; show the links unmarked meanwhile. */}
          <Suspense
            fallback={LINKS.map(({ href, label }) => (
              <Link key={href} href={href} className={linkClass}>
                {label}
              </Link>
            ))}
          >
            {LINKS.map(({ href, label }) => (
              <HeaderLink key={href} href={href} className={linkClass}>
                {label}
              </HeaderLink>
            ))}
          </Suspense>
        </nav>
        {/* Reads the session, so it streams in; the rest of the header is static. */}
        <Suspense fallback={null}>
          <HeaderUser />
        </Suspense>
      </div>
    </header>
  );
}
