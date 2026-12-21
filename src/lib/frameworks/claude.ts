import "server-only";

import {
  createSdkMcpServer,
  query,
  tool as sdkTool,
  type HookCallback,
  type Options,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import { config } from "../config.ts";
import type { Embedder } from "../embeddings.ts";
import type { CallUsage } from "../providers.ts";
import type { Tool } from "../tool.ts";
import {
  MAX_OUTPUT_TOKENS,
  MAX_STEPS,
  RESEARCHER_INSTRUCTIONS,
  researchResult,
  runResearchTool,
  type ResearchResult,
  type ResearchToolCall,
  type Topic,
} from "./researcher.ts";
import { Notebook, researchTools } from "./tools.ts";

/**
 * The researcher on the Claude Agent SDK: one agent whose only tools are the 4 shared
 * research tools, served from an MCP server in this process. `tools: []` offers none of
 * the SDK's built-in tools (no files, no shell), the instructions replace the SDK's
 * minimal default system prompt, and the run is billed to ANTHROPIC_API_KEY.
 */

/** The in-process MCP server the research tools are served from, by this name. */
export const RESEARCH_SERVER = "research";

/** The PreToolUse hook, and how many tool calls it saw. */
export type ToolLog = { hook: HookCallback; count(): number };

/** A PreToolUse hook that logs every tool call with `log` and counts it, in its closure. */
export function toolLog(log: (tool: string) => void = () => {}): ToolLog {
  let count = 0;
  return {
    hook: async (input) => {
      if (input.hook_event_name === "PreToolUse") {
        count += 1;
        log(input.tool_name);
      }
      return { continue: true };
    },
    count: () => count,
  };
}

/** A research tool as an SDK MCP tool, run through `runTool`, recording each call. */
function asSdkTool(registered: Tool, toolCalls: ResearchToolCall[]) {
  return sdkTool(
    registered.name,
    registered.description,
    registered.input.shape,
    async (args) => {
      const ran = await runResearchTool(
        [registered],
        registered.name,
        args,
        toolCalls,
      );
      return {
        content: [{ type: "text" as const, text: ran.result }],
        isError: ran.isError,
      };
    },
  );
}

/**
 * The SDK options for one run: the instructions as the whole system prompt, no
 * built-in tool, only the research server's 4 tools allowed, the shared step limit as
 * maxTurns, the hook, no user or project settings, and an environment with only the
 * API key and what the SDK's process needs.
 */
export function claudeOptions({
  model,
  tools,
  toolCalls,
  hook,
}: {
  model: string;
  tools: Tool[];
  /** Where each tool call is recorded as it runs. */
  toolCalls: ResearchToolCall[];
  hook: HookCallback;
}): Options {
  return {
    model,
    systemPrompt: RESEARCHER_INSTRUCTIONS,
    tools: [],
    mcpServers: {
      [RESEARCH_SERVER]: createSdkMcpServer({
        name: RESEARCH_SERVER,
        version: "1.0.0",
        tools: tools.map((tool) => asSdkTool(tool, toolCalls)),
      }),
    },
    allowedTools: tools.map((tool) => `mcp__${RESEARCH_SERVER}__${tool.name}`),
    hooks: { PreToolUse: [{ hooks: [hook] }] },
    maxTurns: MAX_STEPS,
    settingSources: [],
    // Only the research server: no MCP server from .mcp.json, user settings or plugins.
    strictMcpConfig: true,
    env: {
      ...config.agentKeyEnv,
      // Claude Code's cap on each call's output, the same as the other frameworks'.
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(MAX_OUTPUT_TOKENS),
    },
  };
}

/** Runs the SDK: its `query` by default, a scripted generator in tests. */
export type ClaudeQuery = (params: {
  prompt: string;
  options: Options;
}) => AsyncIterable<SDKMessage>;

/** A ResearchResult, and how many tool calls the PreToolUse hook counted. */
export type ClaudeResult = ResearchResult & { hookCalls: number };

/**
 * Researches `topic` on `model`. Throws when the SDK is billed to anything but
 * ANTHROPIC_API_KEY, when a model other than `model` answers, and when the run ends
 * without success (the turn limit included).
 */
export async function runClaude({
  topic,
  model,
  embedder,
  log,
  run = query,
}: {
  topic: Topic;
  model: string;
  embedder: Embedder | null;
  log?: (tool: string) => void;
  run?: ClaudeQuery;
}): Promise<ClaudeResult> {
  const started = Date.now();
  const notebook = new Notebook();
  const toolCalls: ResearchToolCall[] = [];
  const hooks = toolLog(log);
  const options = claudeOptions({
    model,
    tools: researchTools(notebook, embedder),
    toolCalls,
    hook: hooks.hook,
  });

  let result: Extract<SDKMessage, { type: "result" }> | undefined;
  // Model calls: the distinct API responses the run streamed. A response's blocks, its
  // parallel tool calls among them, share one id. The SDK's num_turns counts otherwise.
  const responses = new Set<string>();
  for await (const message of run({ prompt: topic.question, options })) {
    if (
      message.type === "system" &&
      message.subtype === "init" &&
      message.apiKeySource !== "ANTHROPIC_API_KEY"
    ) {
      throw new Error(
        `The Claude researcher bills ANTHROPIC_API_KEY, but the SDK is using ${message.apiKeySource}.`,
      );
    }
    if (message.type === "assistant") {
      responses.add(message.message.id);
      // Stop the SDK at once: leaving the loop ends the query before another paid call.
      if (responses.size > MAX_STEPS) {
        throw new Error(
          `The Claude researcher made more than ${MAX_STEPS} model calls.`,
        );
      }
    }
    if (message.type === "result") result = message;
  }
  if (!result) throw new Error("The Claude researcher ended without a result.");
  if (result.subtype !== "success") {
    throw new Error(`The Claude researcher failed: ${result.subtype}.`);
  }

  return {
    ...researchResult({
      model,
      notebook,
      toolCalls,
      steps: responses.size,
      usage: usageOf(result.modelUsage, model),
      milliseconds: Date.now() - started,
    }),
    hookCalls: hooks.count(),
  };
}

/**
 * The run's tokens from the SDK's per-model usage, for costOf. The SDK counts input
 * without the cache, which CallUsage includes. Throws for a model other than `model`,
 * and when `model` has no usage, so no call is left unpriced.
 */
export function usageOf(
  modelUsage: Record<
    string,
    {
      inputTokens: number;
      outputTokens: number;
      cacheReadInputTokens: number;
      cacheCreationInputTokens: number;
    }
  >,
  model: string,
): CallUsage {
  const other = Object.keys(modelUsage).find((id) => id !== model);
  if (other) {
    throw new Error(`The run used ${other} as well as ${model}.`);
  }
  const usage = modelUsage[model];
  if (!usage) throw new Error(`The run reported no usage for ${model}.`);
  return {
    inputTokens:
      usage.inputTokens +
      usage.cacheReadInputTokens +
      usage.cacheCreationInputTokens,
    outputTokens: usage.outputTokens,
    inputTokenDetails: {
      cacheReadTokens: usage.cacheReadInputTokens,
      cacheWriteTokens: usage.cacheCreationInputTokens,
    },
  };
}
