import { Suspense, type ReactNode } from "react";

import { describeDeployment, type DeploymentInfo } from "@/lib/deployment";
import { config } from "@/lib/config";
import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { utcMinute } from "@/lib/utils";
import { pageMetadata } from "@/lib/metadata";

import { Button } from "@/components/ui/button";
import { connected } from "@/lib/credentials";

import { LinkCode } from "@/components/link-code";

import { disconnectGithub, linkSlack } from "./actions";
import { GithubTokenForm } from "./github-token";
import { MemorySettings } from "./memories";
import { customer } from "@/lib/customer";

export const metadata = pageMetadata({
  title: "Settings",
  description: `What the chat remembers about you, your GitHub token, your Slack link, and the build of ${customer.assistant} serving this site.`,
  path: "/admin/settings",
});

// A server component: it reads config on the server and sends no JavaScript to the
// browser. It checks who is signed in first, so it renders per request.
// What the chat remembers depends on the browser's cookie, so that part streams in per
// request, inside a Suspense boundary.
export default async function SettingsPage() {
  const user = await requireUser("viewer");
  const deployment = describeDeployment(config.environment, config.deployment);
  const github = await connected(user.id, "github");

  return (
    <main className="max-w-2xl">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <section aria-labelledby="memories-heading" className="mt-10">
        <h2 id="memories-heading" className="text-lg font-medium">
          What {customer.assistant} remembers
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Facts the chat picked up about you, kept with your account on every
          browser.
        </p>
        <Suspense
          fallback={
            <p className="mt-6 text-sm text-muted-foreground">Loading…</p>
          }
        >
          <MemorySettings canForget={permits(user, "admin")} />
        </Suspense>
      </section>

      <section aria-labelledby="github-heading" className="mt-10">
        <h2 id="github-heading" className="text-lg font-medium">
          Your GitHub token
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          A ticket filed or commented on as you from the terminal (
          <code>pnpm chat --as</code> with your user id) goes to GitHub with
          your own token, so GitHub shows who asked; without one it uses the
          deployment&apos;s. It is kept sealed and never shown again. Your user
          id is <code>{user.id}</code>.
        </p>
        {github ? (
          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
            <span>Connected since {utcMinute(github.created_at)} UTC</span>
            <form action={disconnectGithub}>
              <Button type="submit" variant="outline" size="sm">
                Disconnect
              </Button>
            </form>
          </div>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">
            No token connected.
          </p>
        )}
        <GithubTokenForm connected={github !== null} />
      </section>

      {permits(user, "employee") && (
        <section aria-labelledby="slack-heading" className="mt-10">
          <h2 id="slack-heading" className="text-lg font-medium">
            Slack
          </h2>
          <p className="mt-1 mb-4 text-sm text-muted-foreground">
            Link your Slack account, and {customer.assistant} in Slack continues
            your latest conversation, with the tools of your role.
          </p>
          <LinkCode
            label="Link Slack"
            where={`to ${customer.assistant} in Slack`}
            link={linkSlack}
          />
        </section>
      )}

      <section aria-labelledby="deployment-heading" className="mt-10">
        <h2 id="deployment-heading" className="text-lg font-medium">
          Deployment
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          The build of {customer.assistant} that is serving this page.
        </p>

        <dl className="mt-6 divide-y divide-border rounded-lg border border-border bg-card text-card-foreground">
          <Row label="Environment">
            <EnvironmentBadge environment={deployment.environment} />
          </Row>
          <Row label="Commit">
            <Commit commit={deployment.commit} />
          </Row>
          <Row label="Branch">
            {deployment.branch ? (
              <MaybeLink href={deployment.branch.url}>
                <code className="font-mono text-sm">
                  {deployment.branch.name}
                </code>
              </MaybeLink>
            ) : (
              <NotAvailable />
            )}
          </Row>
          <Row label="Deployment URL">
            <UrlValue url={deployment.url} />
          </Row>
          <Row label="Production URL">
            <UrlValue url={deployment.productionUrl} />
          </Row>
        </dl>

        {!deployment.commit && (
          <p className="mt-4 text-sm text-muted-foreground">
            Git and URL details come from Vercel&apos;s system environment
            variables, so they appear only on Vercel deployments.
          </p>
        )}
      </section>
    </main>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_1fr] sm:gap-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm">{children}</dd>
    </div>
  );
}

const ENVIRONMENT_STYLES: Record<DeploymentInfo["environment"], string> = {
  production:
    "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  preview: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  development: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  test: "bg-muted text-muted-foreground",
};

function EnvironmentBadge({
  environment,
}: {
  environment: DeploymentInfo["environment"];
}) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${ENVIRONMENT_STYLES[environment]}`}
    >
      {environment}
    </span>
  );
}

function Commit({ commit }: { commit: DeploymentInfo["commit"] }) {
  if (!commit) return <NotAvailable />;

  // Show only the subject line; the full message is in the title tooltip.
  const subject = commit.message?.split("\n")[0];

  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <MaybeLink href={commit.url}>
        <code className="font-mono text-sm" title={commit.sha}>
          {commit.shortSha}
        </code>
      </MaybeLink>
      {subject && (
        <span
          className="truncate text-muted-foreground"
          title={commit.message ?? undefined}
        >
          {subject}
        </span>
      )}
    </div>
  );
}

function UrlValue({ url }: { url: string | null }) {
  if (!url) return <NotAvailable />;
  return (
    <MaybeLink href={url}>
      <span className="break-all">{url}</span>
    </MaybeLink>
  );
}

function MaybeLink({
  href,
  children,
}: {
  href: string | null;
  children: ReactNode;
}) {
  if (!href) return children;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="underline decoration-border underline-offset-4 hover:decoration-foreground"
    >
      {children}
    </a>
  );
}

function NotAvailable() {
  return <span className="text-muted-foreground">Not available</span>;
}
