import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Deployment, Environment } from "@/lib/config";

// The page reads `config` when it renders, so each test sets the config it needs here.
const mockConfig = vi.hoisted(() => ({
  config: { customer: "fieldstone-supply" } as {
    customer: string;
    environment: Environment;
    commit: string;
    deployment: Deployment;
  },
}));
vi.mock("@/lib/config", () => mockConfig);

import { query } from "@/lib/db";
import { SIGNED_IN } from "@/lib/fixtures/signed-in";

import SettingsPage from "./page";

// Signed in as an admin, unless a test signs in lower: src/lib/protected.test.ts checks
// the refusals.
const signedIn = vi.hoisted(() => ({ role: "admin" as string }));
vi.mock("@/lib/require-user", async () => {
  const fixture = await import("@/lib/fixtures/signed-in");
  return {
    ...fixture,
    requireUser: async () => ({ ...fixture.SIGNED_IN, role: signedIn.role }),
  };
});

const NO_DEPLOYMENT: Deployment = {
  commitSha: null,
  commitMessage: null,
  branch: null,
  gitProvider: null,
  repoOwner: null,
  repoSlug: null,
  url: null,
  productionUrl: null,
};

async function render() {
  return renderToStaticMarkup(await SettingsPage());
}

describe("SettingsPage", () => {
  beforeEach(() => {
    signedIn.role = "admin";
    mockConfig.config = {
      customer: "fieldstone-supply",
      environment: "development",
      commit: "local",
      deployment: NO_DEPLOYMENT,
    };
  });

  it("lets an employee and above link Slack, and shows a viewer no way to", async () => {
    expect(await render()).toContain("Link Slack");
    signedIn.role = "employee";
    expect(await render()).toContain("Link Slack");
    signedIn.role = "viewer";
    expect(await render()).not.toContain("Link Slack");
  });

  it("says the memories are kept with the account, not the browser", async () => {
    const html = await render();
    expect(html).toContain("kept with your account on every browser");
    expect(html).not.toContain("for this browser");
  });

  it("shows whether the person's GitHub token is connected and since when, never the token", async () => {
    await query("DELETE FROM users");
    expect(await render()).toContain("No token connected.");

    await query(
      `INSERT INTO users (id, name, kind, role) VALUES ($1, $2, $3, $4)`,
      [SIGNED_IN.id, SIGNED_IN.name, SIGNED_IN.kind, SIGNED_IN.role],
    );
    await query(
      `INSERT INTO credentials (id, user_id, service, fingerprint, sealed, created_at)
       VALUES ($1, $2, 'github', '0123456789abcdef', 'c2VhbGVk', '2026-12-29T09:30:00Z')`,
      [crypto.randomUUID(), SIGNED_IN.id],
    );
    const html = await render();
    expect(html).toContain("Connected since 2026-12-29 09:30 UTC");
    expect(html).toContain("Disconnect");
    expect(html).not.toContain("c2VhbGVk");
    expect(html).toContain(SIGNED_IN.id);
    // The field is never filled back in.
    expect(html).toMatch(/<input[^>]*type="password"(?![^>]*value=)/);
  });

  it("shows the deployment of a Vercel build with links to GitHub", async () => {
    mockConfig.config = {
      customer: "fieldstone-supply",
      environment: "production",
      commit: "a11a785",
      deployment: {
        commitSha: "a11a785f00c0ffee",
        commitMessage: "Add settings page\n\nDetails",
        branch: "main",
        gitProvider: "github",
        repoOwner: "acme",
        repoSlug: "workbot",
        url: "workbot-abc123.vercel.app",
        productionUrl: "workbot.vercel.app",
      },
    };

    const html = await render();

    expect(html).toContain(">production</span>");
    expect(html).toContain(
      'href="https://github.com/acme/workbot/commit/a11a785f00c0ffee"',
    );
    expect(html).toContain(">a11a785</code>");
    expect(html).toContain(">Add settings page</span>");
    expect(html).not.toContain(">Details<");
    expect(html).toContain('href="https://github.com/acme/workbot/tree/main"');
    expect(html).toContain('href="https://workbot-abc123.vercel.app"');
    expect(html).toContain('href="https://workbot.vercel.app"');
    expect(html).not.toContain("Not available");
  });

  it("marks git and URL details as unavailable outside Vercel", async () => {
    const html = await render();

    expect(html).toContain(">development</span>");
    expect(html.match(/Not available/g)).toHaveLength(4);
    expect(html).toContain("appear only on Vercel deployments");
    expect(html).not.toContain("<a ");
  });
});
