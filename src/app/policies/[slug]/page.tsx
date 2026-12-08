import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Markdown } from "@/components/markdown";
import { pageMetadata } from "@/lib/metadata";
import { POLICY_OWNER_LABELS, getPolicy, listPolicies } from "@/lib/policies";

/** Prerenders every policy at build time; any other slug renders the 404 page. */
export function generateStaticParams() {
  return listPolicies().map(({ slug }) => ({ slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/policies/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const policy = getPolicy(slug);
  if (!policy) notFound();

  return pageMetadata({
    title: `${policy.title} policy`,
    description: policy.summary,
    path: `/policies/${policy.slug}`,
  });
}

/** Formats "2026-11-02" as "November 2, 2026", without shifting it by time zone. */
function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  });
}

export default async function PolicyPage({
  params,
}: PageProps<"/policies/[slug]">) {
  const { slug } = await params;
  const policy = getPolicy(slug);
  if (!policy) notFound();

  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-16">
      <Link
        href="/policies"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        All policies
      </Link>

      <header className="mt-6 border-b border-border pb-6">
        <h1 className="text-3xl font-semibold tracking-tight">
          {policy.title}
        </h1>
        <p className="mt-2 text-pretty text-muted-foreground">
          {policy.summary}
        </p>
        <dl className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Owner</dt>
            <dd>{POLICY_OWNER_LABELS[policy.owner]}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-muted-foreground">Last updated</dt>
            <dd>
              <time dateTime={policy.updated}>
                {formatDate(policy.updated)}
              </time>
            </dd>
          </div>
        </dl>
      </header>

      <article className="mt-8">
        <Markdown>{policy.body}</Markdown>
      </article>
    </main>
  );
}
