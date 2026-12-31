import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestProject } from "vitest/node";

// Starts the production build once with `next start` for every e2e test file, and
// stops it when they finish. Run `pnpm build` first. Its database is a fresh PGlite
// folder, where `pnpm users` first makes a test admin and a test viewer, each with a
// key (e2e/setup.ts signs every request in as the admin unless it sends its own).

const PORT = 3999;
const BASE_URL = `http://localhost:${PORT}`;

/** The webhook secret and repository the e2e server runs with; tests sign deliveries with it. */
const WEBHOOK_SECRET = "e2e-webhook-secret";
const WEBHOOK_REPO = "acme/tickets";
/** The fake Twilio auth token the e2e server checks webhook signatures with. */
const TWILIO_TOKEN = "e2e-twilio-token";
const SLACK_SECRET = "e2e-slack-signing-secret";

declare module "vitest" {
  export interface ProvidedContext {
    baseUrl: string;
    adminKey: string;
    viewerKey: string;
    webhookSecret: string;
    webhookRepo: string;
    twilioToken: string;
    slackSecret: string;
  }
}

/** Makes a user with `pnpm users add` in the database at `url`, and returns its key. */
function addUser(url: string, name: string, role: string): string {
  const output = execFileSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
      "cli/users.ts",
      "add",
      name,
      "--role",
      role,
    ],
    { env: { ...process.env, DATABASE_URL: url }, encoding: "utf8" },
  );
  const key = /(wbk_\S+)$/m.exec(output)?.[1];
  if (!key) throw new Error(`pnpm users printed no key:\n${output}`);
  return key;
}

export default async function setup(project: TestProject) {
  const folder = mkdtempSync(path.join(tmpdir(), "workbot-e2e-"));
  const databaseUrl = `file://${folder}`;
  const adminKey = addUser(databaseUrl, "E2E Admin", "admin");
  const viewerKey = addUser(databaseUrl, "E2E Viewer", "viewer");

  const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
  const server = spawn(
    process.execPath,
    [nextBin, "start", "--port", String(PORT)],
    {
      stdio: "ignore",
      // A fresh database for every run, never .data/pg or a real server.
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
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
        // A fake Twilio account whose public address is the test server, and whose
        // Messaging API is nowhere: a send can't reach Twilio.
        TWILIO_ACCOUNT_SID: `AC${"0".repeat(32)}`,
        TWILIO_AUTH_TOKEN: TWILIO_TOKEN,
        TWILIO_API_URL: "http://127.0.0.1:1",
        TWILIO_WHATSAPP_TEMPLATE: "",
        APP_URL: BASE_URL,
        // A fake Slack app whose Web API is nowhere: a reply can't reach Slack.
        SLACK_BOT_TOKEN: "xoxb-e2e-0000000000",
        SLACK_SIGNING_SECRET: SLACK_SECRET,
        SLACK_API_URL: "http://127.0.0.1:1",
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
  project.provide("adminKey", adminKey);
  project.provide("viewerKey", viewerKey);
  project.provide("webhookSecret", WEBHOOK_SECRET);
  project.provide("webhookRepo", WEBHOOK_REPO);
  project.provide("twilioToken", TWILIO_TOKEN);
  project.provide("slackSecret", SLACK_SECRET);

  return async () => {
    if (server.exitCode === null) {
      const exited = new Promise((resolve) => server.once("exit", resolve));
      server.kill();
      await exited;
    }
    rmSync(folder, { recursive: true, force: true });
  };
}
