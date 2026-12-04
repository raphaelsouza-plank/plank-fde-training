import { afterEach, describe, expect, it, vi } from "vitest";

// env.ts reads process.env when it is first imported, so each test stubs the
// variables, then imports a fresh copy of the module.
async function loadEnv() {
  vi.resetModules();
  return (await import("./env")).env;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("env.environment", () => {
  it("prefers VERCEL_ENV over NODE_ENV", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NODE_ENV", "production");

    expect((await loadEnv()).environment).toBe("preview");
  });

  it("falls back to NODE_ENV outside Vercel", async () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", "test");

    expect((await loadEnv()).environment).toBe("test");
  });

  it("rejects an unknown environment at startup", async () => {
    vi.stubEnv("VERCEL_ENV", "staging");

    await expect(loadEnv()).rejects.toThrow('Invalid environment "staging"');
  });
});

describe("env.deployment", () => {
  it("reads Vercel's system variables", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a11a785f00c0ffee");
    vi.stubEnv("VERCEL_GIT_COMMIT_MESSAGE", "Add tests");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "main");
    vi.stubEnv("VERCEL_GIT_PROVIDER", "github");
    vi.stubEnv("VERCEL_GIT_REPO_OWNER", "acme");
    vi.stubEnv("VERCEL_GIT_REPO_SLUG", "workbot");
    vi.stubEnv("VERCEL_URL", "workbot-abc123.vercel.app");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "workbot.vercel.app");

    expect((await loadEnv()).deployment).toEqual({
      commitSha: "a11a785f00c0ffee",
      commitMessage: "Add tests",
      branch: "main",
      gitProvider: "github",
      repoOwner: "acme",
      repoSlug: "workbot",
      url: "workbot-abc123.vercel.app",
      productionUrl: "workbot.vercel.app",
    });
  });

  it("treats unset and blank variables as null", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", undefined);
    vi.stubEnv("VERCEL_URL", "  ");

    const { deployment } = await loadEnv();

    expect(deployment.commitSha).toBeNull();
    expect(deployment.url).toBeNull();
  });
});

describe("env.version", () => {
  it("is the short commit SHA on Vercel", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "5098034abcdef0123456789");

    expect((await loadEnv()).version).toBe("5098034");
  });

  it('is "local" when no commit SHA is set', async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", undefined);

    expect((await loadEnv()).version).toBe("local");
  });
});
