import { ChevronRight } from "lucide-react";
import Link from "next/link";

import { pageMetadata } from "@/lib/metadata";
import { POLICY_OWNER_LABELS, listPolicies } from "@/lib/policies";

export const metadata = pageMetadata({
  title: "Policies",
  description:
    "Company policies on expenses, travel, time off, security and more, in one place.",
  path: "/policies",
});

/** Every company policy, by title. The files are read once, at build time. */
export default function PoliciesPage() {
  const policies = listPolicies();

  return (
    <main className="mx-auto w-full max-w-5xl px-6 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Policies</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        How we spend, travel, work and keep data safe.
      </p>

      <ul className="mt-10 divide-y divide-border rounded-lg border border-border">
        {policies.map((policy) => (
          <li key={policy.slug}>
            <Link
              href={`/policies/${policy.slug}`}
              className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted/50"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-center sm:gap-4">
                <div className="min-w-0 flex-1">
                  <h2 className="font-medium">{policy.title}</h2>
                  <p className="mt-1 text-sm text-pretty text-muted-foreground">
                    {policy.summary}
                  </p>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {POLICY_OWNER_LABELS[policy.owner]}
                </span>
              </div>
              <ChevronRight
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
              />
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
