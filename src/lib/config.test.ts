import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

// config.ts reads process.env each time a value is accessed, so the tests stub the
// variables, then read the value.
async function loadConfig() {
  return (await import("./config")).config;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("config.environment", () => {
  it("prefers VERCEL_ENV over NODE_ENV", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NODE_ENV", "production");

    expect((await loadConfig()).environment).toBe("preview");
  });

  it("falls back to NODE_ENV when VERCEL_ENV is blank", async () => {
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("NODE_ENV", "production");

    expect((await loadConfig()).environment).toBe("production");
  });

  it("falls back to NODE_ENV outside Vercel", async () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", "test");

    expect((await loadConfig()).environment).toBe("test");
  });

  it("rejects an unknown environment when it is read", async () => {
    vi.stubEnv("VERCEL_ENV", "staging");
    const config = await loadConfig();

    expect(() => config.environment).toThrow('Invalid environment "staging"');
  });
});

describe("config.deployment", () => {
  it("reads Vercel's system variables", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "a11a785f00c0ffee");
    vi.stubEnv("VERCEL_GIT_COMMIT_MESSAGE", "Add tests");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "main");
    vi.stubEnv("VERCEL_GIT_PROVIDER", "github");
    vi.stubEnv("VERCEL_GIT_REPO_OWNER", "acme");
    vi.stubEnv("VERCEL_GIT_REPO_SLUG", "workbot");
    vi.stubEnv("VERCEL_URL", "workbot-abc123.vercel.app");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "workbot.vercel.app");

    expect((await loadConfig()).deployment).toEqual({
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

    const { deployment } = await loadConfig();

    expect(deployment.commitSha).toBeNull();
    expect(deployment.url).toBeNull();
  });
});

describe("config reads", () => {
  it("happen on access, not when the module loads", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", undefined);
    const config = await loadConfig();
    expect(config.commit).toBe("local");

    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "5098034abcdef0123456789");
    expect(config.commit).toBe("5098034");
  });
});

describe("config.commit", () => {
  it("is the first 7 characters of VERCEL_GIT_COMMIT_SHA", async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "5098034abcdef0123456789");

    expect((await loadConfig()).commit).toBe("5098034");
  });

  it('falls back to "local" when the SHA is unset or blank', async () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", undefined);
    expect((await loadConfig()).commit).toBe("local");

    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    expect((await loadConfig()).commit).toBe("local");
  });
});

describe("config.databaseUrl", () => {
  it("is null when DATABASE_URL is unset or blank", async () => {
    vi.stubEnv("DATABASE_URL", undefined);
    expect((await loadConfig()).databaseUrl).toBeNull();

    vi.stubEnv("DATABASE_URL", " ");
    expect((await loadConfig()).databaseUrl).toBeNull();
  });

  it.each([
    "postgres://workbot@localhost:5432/workbot",
    "postgresql://workbot@localhost/workbot",
    "memory://",
    "file:///tmp/workbot-e2e",
  ])("accepts %s", async (url) => {
    vi.stubEnv("DATABASE_URL", url);

    expect((await loadConfig()).databaseUrl).toBe(url);
  });

  it.each([
    "mysql://localhost/workbot",
    // PGlite would store these in folders on disk, not in memory.
    "memory://../.data/pg",
    "memory://x",
  ])("rejects %s when it is read", async (url) => {
    vi.stubEnv("DATABASE_URL", url);
    const config = await loadConfig();

    expect(() => config.databaseUrl).toThrow("Invalid DATABASE_URL");
  });

  const pooled =
    "postgresql://owner:pw@ep-cool-name-a1b2-pooler.c-5.us-east-1.aws.neon.tech/neondb?sslmode=require";
  const direct =
    "postgresql://owner:pw@ep-cool-name-a1b2.c-5.us-east-1.aws.neon.tech/neondb?sslmode=require";

  it("swaps a Neon pooled URL for DATABASE_URL_UNPOOLED", async () => {
    vi.stubEnv("DATABASE_URL", pooled);
    vi.stubEnv("DATABASE_URL_UNPOOLED", direct);

    expect((await loadConfig()).databaseUrl).toBe(direct);
  });

  it("throws on a Neon pooled URL without a direct DATABASE_URL_UNPOOLED", async () => {
    vi.stubEnv("DATABASE_URL", pooled);
    vi.stubEnv("DATABASE_URL_UNPOOLED", undefined);
    const config = await loadConfig();
    expect(() => config.databaseUrl).toThrow("DATABASE_URL_UNPOOLED");

    vi.stubEnv("DATABASE_URL_UNPOOLED", pooled);
    expect(() => config.databaseUrl).toThrow("DATABASE_URL_UNPOOLED");
  });

  it.each([
    "memory://",
    direct,
    "postgres://workbot@localhost:5432/workbot",
    // -pooler elsewhere than the host's first label is no Neon pooled host.
    "postgres://my-pooler@db.example.com/workbot",
    "postgres://db.example.com/my-pooler.db",
  ])("keeps %s, whatever DATABASE_URL_UNPOOLED says", async (url) => {
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("DATABASE_URL_UNPOOLED", direct.replace("ep-", "ep-other-"));

    expect((await loadConfig()).databaseUrl).toBe(url);
  });
});

describe("config.posthogKey", () => {
  it("is the POSTHOG_KEY value", async () => {
    vi.stubEnv("POSTHOG_KEY", "phc_test123");

    expect((await loadConfig()).posthogKey).toBe("phc_test123");
  });

  it("is null when POSTHOG_KEY is unset or blank", async () => {
    vi.stubEnv("POSTHOG_KEY", undefined);
    expect((await loadConfig()).posthogKey).toBeNull();

    vi.stubEnv("POSTHOG_KEY", "  ");
    expect((await loadConfig()).posthogKey).toBeNull();
  });
});

describe("config.isVercel", () => {
  it("is true when VERCEL_ENV is set, for any Vercel environment", async () => {
    vi.stubEnv("VERCEL_ENV", "development");
    expect((await loadConfig()).isVercel).toBe(true);
    vi.stubEnv("VERCEL_ENV", undefined);
    expect((await loadConfig()).isVercel).toBe(false);
  });
});

describe("config.inngestDevAllowed", () => {
  it("allows Inngest's dev mode only on a local dev server or in tests", async () => {
    const cases: [string | undefined, string | undefined, boolean][] = [
      ["development", undefined, true],
      ["test", undefined, true],
      ["development", "development", true],
      ["test", "development", true],
      ["development", "preview", false],
      ["test", "preview", false],
      ["development", "production", false],
      ["production", undefined, false],
      ["production", "preview", false],
      ["production", "production", false],
      [undefined, undefined, false],
      [undefined, "development", false],
    ];
    const config = await loadConfig();

    for (const [node, vercel, allowed] of cases) {
      vi.stubEnv("NODE_ENV", node);
      vi.stubEnv("VERCEL_ENV", vercel);
      expect(
        config.inngestDevAllowed,
        `NODE_ENV=${node} VERCEL_ENV=${vercel}`,
      ).toBe(allowed);
    }
  });

  it("gives each function in config.ts only its own doc comment", () => {
    const source = readFileSync(
      new URL("./config.ts", import.meta.url),
      "utf8",
    );

    expect(source).not.toMatch(/\*\/\s*\n\s*\/\*\*/);
  });
});

describe("config.anthropicApiKey", () => {
  it("is the ANTHROPIC_API_KEY value, or null when unset or blank", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    expect((await loadConfig()).anthropicApiKey).toBe("sk-ant-test");

    vi.stubEnv("ANTHROPIC_API_KEY", " ");
    expect((await loadConfig()).anthropicApiKey).toBeNull();
  });
});

describe("config.agentEnv", () => {
  it("passes only PATH, HOME, TMPDIR, USER and LOGNAME: no API key, so the SDK uses the Claude Code sign-in, and no other secret", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    vi.stubEnv("GITHUB_TOKEN", "secret");
    vi.stubEnv("DATABASE_URL", "postgres://user:pass@host/db");

    const env = (await loadConfig()).agentEnv;

    expect(Object.keys(env).sort()).toEqual([
      "HOME",
      "LOGNAME",
      "PATH",
      "TMPDIR",
      "USER",
    ]);
    expect(JSON.stringify(env)).not.toContain("sk-ant-test");
    expect(JSON.stringify(env)).not.toContain("secret");
    expect(JSON.stringify(env)).not.toContain("postgres://");
  });
});

describe("config.agentKeyEnv", () => {
  it("passes PATH, HOME, TMPDIR and ANTHROPIC_API_KEY, no sign-in token and no other secret", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat-test");
    vi.stubEnv("GITHUB_TOKEN", "secret");
    vi.stubEnv("DATABASE_URL", "postgres://user:pass@host/db");

    const env = (await loadConfig()).agentKeyEnv;

    expect(Object.keys(env).sort()).toEqual([
      "ANTHROPIC_API_KEY",
      "HOME",
      "PATH",
      "TMPDIR",
    ]);
    expect(env.ANTHROPIC_API_KEY).toBe("sk-ant-test");
    expect(JSON.stringify(env)).not.toContain("sk-ant-oat-test");
    expect(JSON.stringify(env)).not.toContain("secret");
    expect(JSON.stringify(env)).not.toContain("postgres://");
  });

  it("throws without ANTHROPIC_API_KEY", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    await expect(loadConfig().then((c) => c.agentKeyEnv)).rejects.toThrow(
      "needs ANTHROPIC_API_KEY",
    );
  });
});

describe("config.agentEnv, signed in with a token", () => {
  it("passes CLAUDE_CODE_OAUTH_TOKEN only when it is set", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", undefined);
    expect((await loadConfig()).agentEnv).not.toHaveProperty(
      "CLAUDE_CODE_OAUTH_TOKEN",
    );

    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat-test");
    expect((await loadConfig()).agentEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      "sk-ant-oat-test",
    );
  });
});

describe("config.agentEnv, local only", () => {
  it("refuses in production and on Vercel, since it runs on your own sign-in", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(loadConfig().then((c) => c.agentEnv)).rejects.toThrow(
      "local use only, not in production",
    );

    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(loadConfig().then((c) => c.agentEnv)).rejects.toThrow(
      "not in preview",
    );

    // Plain Node, as pnpm explain runs, has no NODE_ENV: allowed.
    vi.stubEnv("NODE_ENV", undefined);
    vi.stubEnv("VERCEL_ENV", undefined);
    expect((await loadConfig()).agentEnv.PATH).toBe(process.env.PATH);
  });
});

describe("config.routes", () => {
  it("is the ROUTES value, or null when unset or blank", async () => {
    vi.stubEnv("ROUTES", "generate=anthropic/small");
    expect((await loadConfig()).routes).toBe("generate=anthropic/small");

    vi.stubEnv("ROUTES", undefined);
    expect((await loadConfig()).routes).toBeNull();

    vi.stubEnv("ROUTES", "  ");
    expect((await loadConfig()).routes).toBeNull();
  });
});

describe("config.braveSearchApiKey", () => {
  it("is the BRAVE_SEARCH_API_KEY value", async () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "BSA-test");

    expect((await loadConfig()).braveSearchApiKey).toBe("BSA-test");
  });

  it("is null when BRAVE_SEARCH_API_KEY is unset or blank", async () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", undefined);
    expect((await loadConfig()).braveSearchApiKey).toBeNull();

    vi.stubEnv("BRAVE_SEARCH_API_KEY", "  ");
    expect((await loadConfig()).braveSearchApiKey).toBeNull();
  });
});

describe("config.llmProvider", () => {
  it("defaults to anthropic", async () => {
    vi.stubEnv("LLM_PROVIDER", undefined);
    expect((await loadConfig()).llmProvider).toBe("anthropic");
  });

  it("is claude-cli in development", async () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("LLM_PROVIDER", "claude-cli");
    expect((await loadConfig()).llmProvider).toBe("claude-cli");
  });

  it.each(["production", "preview", "test"])(
    "refuses claude-cli in %s, where a subscription must not serve requests",
    async (environment) => {
      vi.stubEnv("VERCEL_ENV", environment);
      vi.stubEnv("LLM_PROVIDER", "claude-cli");
      const config = await loadConfig();
      expect(() => config.llmProvider).toThrow(
        `allowed only in development, not in ${environment}`,
      );
    },
  );

  it("refuses claude-cli when NODE_ENV is unset, though the environment defaults to development", async () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", undefined);
    vi.stubEnv("LLM_PROVIDER", "claude-cli");
    const config = await loadConfig();
    expect(config.environment).toBe("development");
    expect(() => config.llmProvider).toThrow(
      "allowed only in development, not in an environment without NODE_ENV=development",
    );
  });

  it("refuses claude-cli on a Vercel deployment even with NODE_ENV=development", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("LLM_PROVIDER", "claude-cli");
    const config = await loadConfig();
    expect(() => config.llmProvider).toThrow("not in preview");
  });

  it("rejects an unknown provider", async () => {
    vi.stubEnv("LLM_PROVIDER", "openai");
    const config = await loadConfig();
    expect(() => config.llmProvider).toThrow('Invalid LLM_PROVIDER "openai"');
  });
});

describe("config.alertDailyDollars", () => {
  it("is 5 by default", async () => {
    vi.stubEnv("ALERT_DAILY_DOLLARS", "");
    expect((await loadConfig()).alertDailyDollars).toBe(5);
  });

  it("reads a positive number of dollars", async () => {
    vi.stubEnv("ALERT_DAILY_DOLLARS", "12.5");
    expect((await loadConfig()).alertDailyDollars).toBe(12.5);
  });

  it.each(["0", "-3", "abc", "5 dollars", "1e3", "9".repeat(400)])(
    "refuses %j as a configuration error, never the default",
    async (value) => {
      vi.stubEnv("ALERT_DAILY_DOLLARS", value);
      const config = await loadConfig();
      expect(() => config.alertDailyDollars).toThrow(
        "Invalid ALERT_DAILY_DOLLARS",
      );
    },
  );
});

describe("GitHub settings", () => {
  it("reads GITHUB_REPO alone for the webhook, and the secret, null when unset", async () => {
    const config = await loadConfig();
    vi.stubEnv("GITHUB_TOKEN", "");
    vi.stubEnv("GITHUB_REPO", "acme/tickets");
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "  s3cret  ");
    expect(config.github).toBeNull();
    expect(config.githubRepo).toEqual({ owner: "acme", repo: "tickets" });
    expect(config.githubWebhookSecret).toBe("s3cret");

    vi.stubEnv("GITHUB_TOKEN", "ghp_test");
    expect(config.github).toEqual({
      token: "ghp_test",
      owner: "acme",
      repo: "tickets",
    });

    vi.stubEnv("GITHUB_WEBHOOK_SECRET", " ");
    vi.stubEnv("GITHUB_REPO", "");
    expect(config.githubWebhookSecret).toBeNull();
    expect(config.githubRepo).toBeNull();
    vi.stubEnv("GITHUB_REPO", "not a repo");
    expect(() => config.githubRepo).toThrow("Invalid GITHUB_REPO");
  });
});
