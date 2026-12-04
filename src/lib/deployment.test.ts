import { describe, expect, it } from "vitest";

import { describeDeployment } from "./deployment";
import type { Deployment } from "./config";

const LOCAL: Deployment = {
  commitSha: null,
  commitMessage: null,
  branch: null,
  gitProvider: null,
  repoOwner: null,
  repoSlug: null,
  url: null,
  productionUrl: null,
};

const ON_VERCEL: Deployment = {
  commitSha: "a11a785f00c0ffee",
  commitMessage: "Add tests\n\nLonger body",
  branch: "feature/settings-page",
  gitProvider: "github",
  repoOwner: "acme",
  repoSlug: "workbot",
  url: "workbot-abc123.vercel.app",
  productionUrl: "workbot.vercel.app",
};

describe("describeDeployment", () => {
  it("links the commit and branch on GitHub and adds https to hosts", () => {
    expect(describeDeployment("preview", ON_VERCEL)).toEqual({
      environment: "preview",
      commit: {
        sha: "a11a785f00c0ffee",
        shortSha: "a11a785",
        message: "Add tests\n\nLonger body",
        url: "https://github.com/acme/workbot/commit/a11a785f00c0ffee",
      },
      branch: {
        name: "feature/settings-page",
        url: "https://github.com/acme/workbot/tree/feature/settings-page",
      },
      url: "https://workbot-abc123.vercel.app",
      productionUrl: "https://workbot.vercel.app",
    });
  });

  it("escapes branch names while keeping their slashes", () => {
    const { branch } = describeDeployment("preview", {
      ...ON_VERCEL,
      branch: "fix/a#b",
    });

    expect(branch?.url).toBe("https://github.com/acme/workbot/tree/fix/a%23b");
  });

  it("shows git details without links for providers other than GitHub", () => {
    const info = describeDeployment("production", {
      ...ON_VERCEL,
      gitProvider: "gitlab",
    });

    expect(info.commit).toMatchObject({ shortSha: "a11a785", url: null });
    expect(info.branch).toEqual({ name: "feature/settings-page", url: null });
  });

  it("reports nothing it cannot know outside Vercel", () => {
    expect(describeDeployment("development", LOCAL)).toEqual({
      environment: "development",
      commit: null,
      branch: null,
      url: null,
      productionUrl: null,
    });
  });
});
