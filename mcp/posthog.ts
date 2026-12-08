/**
 * Entry point for the PostHog MCP server: `node mcp/posthog.ts`.
 *
 * Reads POSTHOG_PROJECT_ID and POSTHOG_PERSONAL_KEY (a personal API key, phx_…, with
 * read access to queries and event definitions) from the environment or `.env.local`,
 * and serves `posthogServer` from `src/mcp/posthog.ts` over stdio, for MCP clients such
 * as Claude Code. It runs in plain Node, outside Next.js, so it reads the environment
 * itself instead of through `src/lib/config.ts`, which is server-only.
 *
 * stdout carries the MCP protocol, so everything else goes to stderr.
 */
import { existsSync } from "node:fs";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { posthogApi, posthogServer } from "../src/mcp/posthog.ts";

const ENV_FILE = new URL("../.env.local", import.meta.url);
if (existsSync(ENV_FILE)) {
  // Values already in the environment win over the file.
  process.loadEnvFile(ENV_FILE);
}

const projectId = process.env.POSTHOG_PROJECT_ID?.trim();
const apiKey = process.env.POSTHOG_PERSONAL_KEY?.trim();

const problems = [
  !projectId || !/^\d+$/.test(projectId)
    ? "POSTHOG_PROJECT_ID must be your PostHog project's numeric id"
    : null,
  !apiKey?.startsWith("phx_")
    ? "POSTHOG_PERSONAL_KEY must be a personal API key (phx_…), not the project key (phc_…)"
    : null,
].filter(Boolean);

if (problems.length > 0) {
  console.error(
    `workbot-posthog: ${problems.join("; ")}. Set them in the environment or .env.local.`,
  );
  process.exit(1);
}

const server = posthogServer(
  posthogApi({ projectId: projectId!, apiKey: apiKey! }),
);

async function shutdown() {
  await server.close();
  process.exit(0);
}
process.stdin.on("close", shutdown);
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await server.connect(new StdioServerTransport());
console.error(`workbot-posthog: serving project ${projectId} on stdio.`);
