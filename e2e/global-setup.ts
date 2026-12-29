import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import type { TestProject } from "vitest/node";

// Starts the production build once with `next start` for every e2e test file, and
// stops it when they finish. Run `pnpm build` first.

const PORT = 3999;
const BASE_URL = `http://localhost:${PORT}`;

/** The webhook secret and repository the e2e server runs with; tests sign deliveries with it. */
const WEBHOOK_SECRET = "e2e-webhook-secret";
const WEBHOOK_REPO = "acme/tickets";

declare module "vitest" {
  export interface ProvidedContext {
    baseUrl: string;
    webhookSecret: string;
    webhookRepo: string;
  }
}

export default async function setup(project: TestProject) {
  const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
  const server = spawn(
    process.execPath,
    [nextBin, "start", "--port", String(PORT)],
    {
      stdio: "ignore",
      // A fresh in-memory database for every run, never .data/pg or a real server.
      env: {
        ...process.env,
        DATABASE_URL: "memory://",
        // No paid key, whatever .env.local holds (next start reads it, but never over a
        // variable already set): the paid routes are open, so a request that got past
        // its checks would otherwise spend real credit. They answer 503 instead.
        ANTHROPIC_API_KEY: "",
        CLAUDE_CODE_OAUTH_TOKEN: "",
        VOYAGE_API_KEY: "",
        BRAVE_SEARCH_API_KEY: "",
        LLM_PROVIDER: "anthropic",
        // The webhook's, without GITHUB_TOKEN: nothing pulls from a real GitHub.
        GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
        GITHUB_REPO: WEBHOOK_REPO,
        GITHUB_TOKEN: "",
      },
    },
  );

  const deadline = Date.now() + 20_000;
  while (true) {
    if (server.exitCode !== null) {
      throw new Error(
        `next start exited with code ${server.exitCode}. Did you run pnpm build?`,
      );
    }
    if (Date.now() > deadline) {
      server.kill();
      throw new Error("next start did not respond within 20s");
    }
    try {
      await fetch(`${BASE_URL}/api/health`);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  project.provide("baseUrl", BASE_URL);
  project.provide("webhookSecret", WEBHOOK_SECRET);
  project.provide("webhookRepo", WEBHOOK_REPO);

  return () => {
    server.kill();
  };
}
