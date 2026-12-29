import type {
  HookCallback,
  McpSdkServerConfigWithInstance,
  Options,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asAdmin } from "@/lib/fixtures/operator";

import { costOf } from "../providers";
import {
  claudeOptions,
  RESEARCH_SERVER,
  runClaude,
  toolLog,
  usageOf,
  type ClaudeQuery,
} from "./claude";
import {
  MAX_OUTPUT_TOKENS,
  MAX_STEPS,
  readTopics,
  RESEARCHER_INSTRUCTIONS,
} from "./researcher";
import { Notebook, researchTools } from "./tools";

const HAIKU = "claude-haiku-5-5";
const refunds = readTopics().find((topic) => topic.id === "refunds")!;
const FINDING = {
  text: "Support can refund up to $200 without approval.",
  source: "Refunds",
};
const USAGE = {
  inputTokens: 300,
  outputTokens: 40,
  cacheReadInputTokens: 50,
  cacheCreationInputTokens: 20,
};

beforeEach(() => vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test"));
afterEach(() => vi.unstubAllEnvs());

/**
 * A scripted `query`: it reports the key it bills, then, for each call, runs the
 * PreToolUse hook and the tool on the research server, as the SDK would, then ends with
 * `result`.
 */
function scripted(
  calls: [string, Record<string, unknown>][],
  {
    apiKeySource = "ANTHROPIC_API_KEY",
    result = {},
    answers = 1,
  }: {
    apiKeySource?: string;
    result?: Record<string, unknown>;
    /** Responses after the tool calls: the final answer, by default. */
    answers?: number;
  } = {},
) {
  const seen: Options[] = [];
  const run: ClaudeQuery = async function* ({ options }) {
    seen.push(options);
    yield { type: "system", subtype: "init", apiKeySource } as SDKMessage;
    const server = options.mcpServers![
      RESEARCH_SERVER
    ] as McpSdkServerConfigWithInstance;
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(serverSide);
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
    const hook = options.hooks!.PreToolUse![0]!.hooks[0]!;
    for (const [index, [name, args]] of calls.entries()) {
      // One API response per call, sent as two streamed messages with the same id.
      for (let block = 0; block < 2; block += 1) {
        yield {
          type: "assistant",
          message: { id: `msg-${index}` },
        } as unknown as SDKMessage;
      }
      const tool = `mcp__${RESEARCH_SERVER}__${name}`;
      await hook(
        {
          hook_event_name: "PreToolUse",
          tool_name: tool,
          tool_input: args,
          tool_use_id: name,
        } as never,
        name,
        { signal: new AbortController().signal },
      );
      await client.callTool({ name, arguments: args });
    }
    await client.close();
    for (let answer = 0; answer < answers; answer += 1) {
      yield {
        type: "assistant",
        message: { id: `answer-${answer}` },
      } as unknown as SDKMessage;
    }
    yield {
      type: "result",
      subtype: "success",
      num_turns: calls.length + 1,
      modelUsage: { [HAIKU]: USAGE },
      ...result,
    } as unknown as SDKMessage;
  };
  return { run, seen };
}

const researchCalls: [string, Record<string, unknown>][] = [
  ["search", { query: "refund limit" }],
  ["save_finding", FINDING],
  ["write_report", { report: "Up to $200 alone (Refunds)." }],
];

describe("claudeOptions", () => {
  it("offers no built-in tool, allows only the 4 research tools and keeps the shared step limit", () => {
    const hook: HookCallback = async () => ({ continue: true });
    const options = claudeOptions({
      model: HAIKU,
      tools: researchTools(new Notebook(), null),
      toolCalls: [],
      hook,
    });

    expect(options.tools).toEqual([]);
    expect(options.allowedTools).toEqual([
      "mcp__research__search",
      "mcp__research__read_url",
      "mcp__research__save_finding",
      "mcp__research__write_report",
    ]);
    // A string replaces the SDK's default system prompt entirely.
    expect(options.systemPrompt).toBe(RESEARCHER_INSTRUCTIONS);
    expect(options.maxTurns).toBe(MAX_STEPS);
    expect(options.settingSources).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.hooks?.PreToolUse?.[0]?.hooks).toEqual([hook]);
    expect(Object.keys(options.env!).sort()).toEqual([
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
      "HOME",
      "PATH",
      "TMPDIR",
    ]);
    expect(options.env!.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe(
      String(MAX_OUTPUT_TOKENS),
    );
  });
});

describe("toolLog", () => {
  it("logs and counts every PreToolUse call in its closure", async () => {
    const logged: string[] = [];
    const log = toolLog((tool) => logged.push(tool));
    const signal = new AbortController().signal;
    for (const tool of ["mcp__research__search", "mcp__research__read_url"]) {
      await log.hook(
        { hook_event_name: "PreToolUse", tool_name: tool } as never,
        undefined,
        { signal },
      );
    }

    expect(log.count()).toBe(2);
    expect(logged).toEqual([
      "mcp__research__search",
      "mcp__research__read_url",
    ]);
  });
});

describe("runClaude", () => {
  it(
    "returns the shared result, with every tool call, the hook's count and costOf's dollars",
    asAdmin(async () => {
      const { run } = scripted(researchCalls);
      const logged: string[] = [];

      const result = await runClaude({
        topic: refunds,
        model: HAIKU,
        embedder: null,
        log: (tool) => logged.push(tool),
        run,
      });

      const usage = {
        inputTokens: 370,
        outputTokens: 40,
        inputTokenDetails: { cacheReadTokens: 50, cacheWriteTokens: 20 },
      };
      expect(result).toMatchObject({
        model: HAIKU,
        report: "Up to $200 alone (Refunds).",
        findings: [FINDING],
        steps: 4,
        hookCalls: 3,
        usage: {
          inputTokens: 370,
          outputTokens: 40,
          cacheReadTokens: 50,
          cacheWriteTokens: 20,
        },
        dollars: costOf(HAIKU, usage),
      });
      expect(result.toolCalls.map((call) => call.name)).toEqual([
        "search",
        "save_finding",
        "write_report",
      ]);
      expect(logged).toEqual(
        researchCalls.map(([name]) => `mcp__${RESEARCH_SERVER}__${name}`),
      );
    }),
  );

  it("counts model calls as the API responses streamed, not the SDK's num_turns", async () => {
    // The live run that found it: 4 responses, num_turns 12.
    const { run } = scripted(researchCalls, { result: { num_turns: 12 } });
    const result = await runClaude({
      topic: refunds,
      model: HAIKU,
      embedder: null,
      run,
    });
    expect(result.steps).toBe(4);
  });

  it("refuses a run the SDK bills to anything but ANTHROPIC_API_KEY", async () => {
    const { run } = scripted(researchCalls, { apiKeySource: "oauth" });
    await expect(
      runClaude({ topic: refunds, model: HAIKU, embedder: null, run }),
    ).rejects.toThrow("bills ANTHROPIC_API_KEY, but the SDK is using oauth");
  });

  it("fails loudly when the SDK stops at the turn limit", async () => {
    const { run } = scripted([], { result: { subtype: "error_max_turns" } });
    await expect(
      runClaude({ topic: refunds, model: HAIKU, embedder: null, run }),
    ).rejects.toThrow("The Claude researcher failed: error_max_turns.");
  });

  it("stops the SDK on the model call past MAX_STEPS, before any more", async () => {
    const { run } = scripted([], { answers: MAX_STEPS + 5 });
    let streamed = 0;
    const counted: ClaudeQuery = async function* (params) {
      for await (const message of run(params)) {
        if (message.type === "assistant") streamed += 1;
        yield message;
      }
    };
    await expect(
      runClaude({ topic: refunds, model: HAIKU, embedder: null, run: counted }),
    ).rejects.toThrow(`made more than ${MAX_STEPS} model calls`);
    expect(streamed).toBe(MAX_STEPS + 1);
  });
});

describe("usageOf", () => {
  it("adds the cache to the input, as CallUsage counts it, and refuses another model", () => {
    expect(usageOf({ [HAIKU]: USAGE }, HAIKU)).toEqual({
      inputTokens: 370,
      outputTokens: 40,
      inputTokenDetails: { cacheReadTokens: 50, cacheWriteTokens: 20 },
    });
    expect(() =>
      usageOf({ [HAIKU]: USAGE, "claude-sonnet-5-5": USAGE }, HAIKU),
    ).toThrow("The run used claude-sonnet-5-5 as well as claude-haiku-5-5.");
    expect(() => usageOf({}, HAIKU)).toThrow(
      "The run reported no usage for claude-haiku-5-5.",
    );
  });
});
