/**
 * Streams a real reply from the default Anthropic model (Claude Haiku 5.5), with WorkBot's
 * system prompt, to stdout: `pnpm try:anthropic "Say hello in five words"`. With
 * `--provider claude` first, it goes through the Claude CLI on your own subscription
 * instead (`pnpm try:anthropic --provider claude "Say hi"`), for local use only.
 *
 * Reads ANTHROPIC_API_KEY from the environment or `.env.local`. It runs in plain Node,
 * outside Next.js, so it loads the file itself instead of going through
 * `src/lib/config.ts`, which is server-only. The tokens used go to stderr.
 */
import { existsSync } from "node:fs";

import Anthropic from "@anthropic-ai/sdk";

import { anthropic, claudeCli } from "../src/lib/providers.ts";
import { SYSTEM_PROMPT } from "../src/lib/system-prompt.ts";

const ENV_FILE = new URL("../.env.local", import.meta.url);
if (existsSync(ENV_FILE)) {
  // Values already in the environment win over the file.
  process.loadEnvFile(ENV_FILE);
}

const args = process.argv.slice(2);
const useCli = args[0] === "--provider" && args[1] === "claude";
if (args[0] === "--provider" && !useCli) {
  console.error(
    `try:anthropic: unknown provider "${args[1] ?? ""}"; use claude.`,
  );
  process.exit(1);
}
const prompt =
  (useCli ? args.slice(2) : args).join(" ").trim() ||
  "Say hello in five words.";
const provider = useCli ? claudeCli() : anthropic();

try {
  const usage = await provider.stream(
    {
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: prompt }],
      // The CLI has no output-token limit and ignores this.
      maxTokens: 1024,
    },
    { text: (text) => process.stdout.write(text) },
  );
  process.stdout.write("\n");
  console.error(
    `${provider.models[0].id}: ${usage.inputTokens} input, ${usage.outputTokens} output tokens`,
  );
} catch (error) {
  // API errors, a missing key (CredentialsError) and CLI failures get one line, not a
  // stack trace.
  if (!(error instanceof Anthropic.AnthropicError) && !useCli) throw error;
  console.error(`try:anthropic: ${(error as Error).message}`);
  process.exit(1);
}
