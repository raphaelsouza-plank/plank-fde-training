import "server-only";

import { config } from "@/lib/config";
import { anthropic, claudeCli, type Provider } from "@/lib/providers";

/**
 * The provider the server's model calls go through, chosen by LLM_PROVIDER: `anthropic`
 * (the default, with ANTHROPIC_API_KEY) or, in development only, `claude-cli`, the Claude
 * CLI on the developer's own subscription. Server code calls this, never a factory.
 */
export function getProvider(): Provider {
  return config.llmProvider === "claude-cli" ? claudeCli() : anthropic();
}
