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

import SettingsPage from "./page";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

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
    mockConfig.config = {
      customer: "fieldstone-supply",
      environment: "development",
      commit: "local",
      deployment: NO_DEPLOYMENT,
    };
  });

  it("says the memories are kept with the account, not the browser", async () => {
    const html = await render();
    expect(html).toContain("kept with your account on every browser");
    expect(html).not.toContain("for this browser");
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
