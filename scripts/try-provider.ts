/**
 * Streams a real reply from the default Anthropic model (Claude Haiku 5.5), with WorkBot's
 * system prompt, to stdout: `pnpm try:anthropic "Say hello in five words"`.
 *
 * Reads ANTHROPIC_API_KEY from the environment or `.env.local`. It runs in plain Node,
 * outside Next.js, so it loads the file itself instead of going through
 * `src/lib/config.ts`, which is server-only. The tokens used go to stderr.
 */
import { existsSync } from "node:fs";

import Anthropic from "@anthropic-ai/sdk";

import { anthropic } from "../src/lib/providers.ts";
import { SYSTEM_PROMPT } from "../src/lib/system-prompt.ts";

const ENV_FILE = new URL("../.env.local", import.meta.url);
if (existsSync(ENV_FILE)) {
  // Values already in the environment win over the file.
  process.loadEnvFile(ENV_FILE);
}

const prompt =
  process.argv.slice(2).join(" ").trim() || "Say hello in five words.";
const provider = anthropic();

try {
  const usage = await provider.stream(
    {
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: prompt }],
      maxTokens: 1024,
    },
    (text) => process.stdout.write(text),
  );
  process.stdout.write("\n");
  console.error(
    `${provider.models[0].id}: ${usage.inputTokens} input, ${usage.outputTokens} output tokens`,
  );
} catch (error) {
  // API errors, and a missing key (CredentialsError), get one line, not a stack trace.
  if (!(error instanceof Anthropic.AnthropicError)) throw error;
  console.error(`try:anthropic: ${error.message}`);
  process.exit(1);
}
