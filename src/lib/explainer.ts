import "server-only";

import {
  createSdkMcpServer,
  query,
  tool as sdkTool,
  type AgentDefinition,
  type HookCallback,
  type HookCallbackMatcher,
  type HookEvent,
  type HookJSONOutput,
  type Options,
} from "@anthropic-ai/claude-agent-sdk";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too.
import { config } from "./config.ts";
import { readPolicy, searchKnowledgeBase } from "./knowledge-tools.ts";
import { readPolicies, type Policy } from "./policies.ts";
import { runTool } from "./providers.ts";
import type { Tool } from "./tools.ts";

/**
 * The explainer: a question about the company policies answered by three agents on the
 * Claude Agent SDK. An orchestrator runs a researcher, which lists sourced facts from
 * the policies, a writer, which drafts the reply from those facts, and an editor, which
 * checks every claim traces to a fact. Hooks keep every subagent in the foreground,
 * check each one's output in code, and record a trace of every call and handoff.
 */

/** The in-process MCP server the knowledge tools are served over, by this name. */
export const KNOWLEDGE_SERVER = "knowledge";

/** The SDK's name for each knowledge tool: `mcp__<server>__<tool>`. */
export const KNOWLEDGE_TOOLS = [
  `mcp__${KNOWLEDGE_SERVER}__search_knowledge_base`,
  `mcp__${KNOWLEDGE_SERVER}__read_policy`,
];

/** The SDK tool that runs a subagent, which two of the hooks watch. */
export const AGENT_TOOL = "Agent";

/**
 * Tools no subagent may use, as a second guard besides each one's own `tools` list:
 * nothing that runs commands, edits files or reaches the web.
 */
export const DENIED_TOOLS = ["Bash", "Write", "Edit", "WebFetch", "WebSearch"];

/**
 * One explanation's limits: orchestrator turns, estimated dollars across every agent,
 * and time. A guardrail that keeps blocking a call can't run past them.
 */
export const EXPLAINER_LIMITS = {
  maxTurns: 20,
  maxBudgetUsd: 0.5,
  timeMs: 300_000,
};

/** How many times the orchestrator may go back to the writer on REVISE. */
export const MAX_REVISIONS = 2;

/**
 * A registry tool as an SDK MCP tool: the same name, description and Zod shape, run
 * through `runTool`, so its input is validated and a failure comes back as an error.
 */
function asSdkTool(registered: Tool) {
  return sdkTool(
    registered.name,
    registered.description,
    registered.input.shape,
    async (args) => {
      const call = await runTool([registered], registered.name, args);
      return {
        content: [{ type: "text" as const, text: call.result }],
        isError: call.isError,
      };
    },
  );
}

/** search_knowledge_base and read_policy as SDK tools, sharing one read of the policies. */
export function knowledgeTools(policies: Policy[] = readPolicies()) {
  return [searchKnowledgeBase(policies), readPolicy(policies)].map(asSdkTool);
}

/** The knowledge tools, served to the SDK in this process. */
export function knowledgeServer() {
  return createSdkMcpServer({
    name: KNOWLEDGE_SERVER,
    version: "1.0.0",
    tools: knowledgeTools(),
  });
}

/**
 * The three subagents, each on the model its work needs: the researcher reads and
 * lists, which Haiku is fast and cheap enough for; writing and judging get Sonnet.
 */
export const AGENTS = {
  researcher: {
    description:
      "Finds the facts that answer a question in the company policies, each with its source.",
    model: "haiku",
    tools: KNOWLEDGE_TOOLS,
    disallowedTools: DENIED_TOOLS,
    prompt: [
      "You are the researcher. Find the facts in the company policies that answer the question you are given, and nothing else.",
      "Search the policies with search_knowledge_base, then read the relevant ones in full with read_policy.",
      'Answer with only the list of facts, one per line, each starting with "- ". End every fact with its source in brackets, the policy\'s slug as policy:<slug>, for example:',
      "- A support agent can approve a refund of up to $200 alone. [policy:refunds]",
      "Never list a fact you didn't read in a policy. If the policies don't answer the question, say so in one line instead of a list.",
    ].join("\n"),
  },
  writer: {
    description:
      "Writes the reply to a question from the researcher's facts, or revises it from the editor's edits.",
    model: "sonnet",
    tools: [],
    // No MCP tools either: the writer and editor work only from what they are given.
    disallowedTools: [...DENIED_TOOLS, "mcp__*"],
    prompt: [
      "You are the writer. Write a short, plain reply to the employee's question using only the facts you are given.",
      "Every claim in the reply must come from one of those facts; leave out anything they don't say, and keep the sources' policy names where they help.",
      "When you are given a draft and numbered edits, apply every edit and return the whole revised reply.",
      "Answer with the reply only.",
    ].join("\n"),
  },
  editor: {
    description:
      "Checks a draft reply against the researcher's facts and approves it or asks for numbered edits.",
    model: "sonnet",
    tools: [],
    // No MCP tools either: the writer and editor work only from what they are given.
    disallowedTools: [...DENIED_TOOLS, "mcp__*"],
    prompt: [
      "You are the editor. You are given the question, the researcher's facts and a draft reply.",
      "Check that every claim in the draft traces to one of the facts and that the draft answers the question.",
      "If it does, answer APPROVED alone, with nothing else.",
      "Otherwise answer REVISE on the first line, then the edits as a numbered list, one per line (1. … 2. …), each saying what to change and why.",
    ].join("\n"),
  },
} satisfies Record<string, AgentDefinition>;

export type ExplainerAgent = keyof typeof AGENTS;

/** The workflow, written as the orchestrator's system prompt. */
export const ORCHESTRATOR_PROMPT = `You are the orchestrator of WorkBot's explainer. You answer an employee's question about the company policies by running three agents with the Agent tool, one at a time, and you never answer from your own knowledge.

1. Run the researcher (subagent_type: "researcher") with the question. It returns the facts, each ending with its source in brackets.
2. Run the writer (subagent_type: "writer") with the question and the facts, word for word. It returns a draft.
3. Run the editor (subagent_type: "editor") with the question, the facts and the draft. It answers APPROVED alone, or REVISE with numbered edits.
4. On REVISE, run the writer again with the question, the facts, the draft and the edits, then the editor again on the new draft. Go back to the writer at most ${MAX_REVISIONS} times.

If a call to an agent is blocked with a reason, follow the reason: run that agent again with what it asks for. A blocked call doesn't count as one of the ${MAX_REVISIONS} revisions.

End with exactly one of these:
- When the editor approves: APPROVED on the first line, then the reply.
- When the editor still asks for edits after ${MAX_REVISIONS} revisions: NOT APPROVED on the first line, then the latest draft, then the editor's remaining edits as a numbered list, for a person to finish.`;

/** The text a subagent returned, from the Agent tool's response. */
export function agentOutput(response: unknown): string {
  if (typeof response === "string") return response;
  if (response && typeof response === "object" && "content" in response) {
    const content = (response as { content: unknown }).content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) =>
          part && typeof part === "object" && "text" in part
            ? String((part as { text: unknown }).text)
            : "",
        )
        .join("");
    }
  }
  return "";
}

/** The subagent an Agent call runs, from its input. */
function subagentOf(toolInput: unknown): string | undefined {
  if (toolInput && typeof toolInput === "object") {
    const type = (toolInput as { subagent_type?: unknown }).subagent_type;
    if (typeof type === "string") return type;
  }
  return undefined;
}

/** A line of the researcher's list: a bullet or a numbered item. */
const FACT_LINE = /^\s*(?:[-*•]|\d+[.)])\s+/;
/** A fact's source: text in brackets at the end of its line. */
const SOURCED = /\[[^\]]+\]\s*$/;
/** An editor's edit: a numbered line. */
const NUMBERED_EDIT = /^\s*\d+[.)]\s+\S/;

/** The researcher's facts that don't end with a source in brackets. */
export function unsourcedFacts(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => FACT_LINE.test(line))
    .filter((line) => !SOURCED.test(line))
    .map((line) => line.trim());
}

/** True for an editor answer that asks for edits but lists none. */
export function reviseWithoutEdits(output: string): boolean {
  const lines = output.trim().split("\n");
  if (!/^\s*REVISE\b/.test(lines[0] ?? "")) return false;
  return !lines.some((line) => NUMBERED_EDIT.test(line));
}

/**
 * foreground: a PreToolUse hook on the Agent tool. It sets run_in_background: false on
 * every call, so the subagent finishes and the orchestrator gets its result, not a task
 * id to wait for.
 */
export const foreground: HookCallback = async (input) => {
  if (
    input.hook_event_name !== "PreToolUse" ||
    input.tool_name !== AGENT_TOOL
  ) {
    return {};
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      updatedInput: {
        ...(input.tool_input as Record<string, unknown>),
        run_in_background: false,
      },
    },
  };
};

/**
 * guardrail: a PostToolUse hook on the Agent tool, the checks in code rather than in a
 * prompt. It blocks a researcher output with any fact that has no source, and an
 * editor's REVISE with no numbered edits; the reason reaches the orchestrator as
 * feedback on the call and tells it to run the agent again.
 */
export const guardrail: HookCallback = async (input) => {
  if (
    input.hook_event_name !== "PostToolUse" ||
    input.tool_name !== AGENT_TOOL
  ) {
    return {};
  }
  const agent = subagentOf(input.tool_input);
  const output = agentOutput(input.tool_response);

  if (agent === "researcher") {
    const unsourced = unsourcedFacts(output);
    if (unsourced.length > 0) {
      return block(
        `The researcher listed ${unsourced.length} fact(s) without a source:\n` +
          unsourced.map((fact) => `  ${fact}`).join("\n") +
          "\nRun the researcher again and tell it to end every fact with its source " +
          "in brackets, such as [policy:refunds], and to leave out any fact it can't source.",
      );
    }
  }
  if (agent === "editor" && reviseWithoutEdits(output)) {
    return block(
      "The editor answered REVISE without any numbered edits, so the writer has nothing " +
        "to apply. Run the editor again and tell it to list each edit as a numbered " +
        "line (1. … 2. …), or to answer APPROVED alone.",
    );
  }
  return {};
};

/**
 * researcherOnly: a PreToolUse hook on the knowledge tools that denies them to anyone but
 * the researcher, so the orchestrator can't read the policies itself and skip the
 * researcher and its sourcing check. The reason tells it to run the researcher.
 */
export const researcherOnly: HookCallback = async (input) => {
  if (
    input.hook_event_name !== "PreToolUse" ||
    !KNOWLEDGE_TOOLS.includes(input.tool_name) ||
    input.agent_type === "researcher"
  ) {
    return {};
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        "Only the researcher reads the policies. Run the researcher with the Agent " +
        'tool (subagent_type: "researcher") to get the facts and their sources.',
    },
  };
};

function block(reason: string): HookJSONOutput {
  return { decision: "block", reason };
}

/** One traced step: a tool call or, for the Agent tool, a handoff to a subagent. */
export type TraceEntry = {
  time: string;
  event: "PreToolUse" | "PostToolUse";
  /** Who made the call: a subagent's type, or the orchestrator. */
  agent: string;
  tool: string;
  toolUseId: string | undefined;
  /** For an Agent call, the subagent it hands the work to. */
  handoff?: string;
};

/**
 * record: a hook on both PreToolUse and PostToolUse that adds every tool call, and every
 * handoff to a subagent, to `trace` with the agent that made it and the time.
 */
export function record(
  trace: TraceEntry[],
  now: () => Date = () => new Date(),
): HookCallback {
  return async (input, toolUseId) => {
    if (
      input.hook_event_name !== "PreToolUse" &&
      input.hook_event_name !== "PostToolUse"
    ) {
      return {};
    }
    const entry: TraceEntry = {
      time: now().toISOString(),
      event: input.hook_event_name,
      agent: input.agent_type ?? "orchestrator",
      tool: input.tool_name,
      toolUseId: toolUseId ?? input.tool_use_id,
    };
    if (input.tool_name === AGENT_TOOL) {
      const handoff = subagentOf(input.tool_input);
      if (handoff) entry.handoff = handoff;
    }
    trace.push(entry);
    return {};
  };
}

/**
 * The hooks, wired to their events: foreground and guardrail on Agent only,
 * researcherOnly on the knowledge tools, and record on every tool.
 */
export function explainerHooks(
  trace: TraceEntry[],
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const recorder = record(trace);
  return {
    PreToolUse: [
      { matcher: AGENT_TOOL, hooks: [foreground] },
      { matcher: `mcp__${KNOWLEDGE_SERVER}__.*`, hooks: [researcherOnly] },
      { hooks: [recorder] },
    ],
    PostToolUse: [
      { matcher: AGENT_TOOL, hooks: [guardrail] },
      { hooks: [recorder] },
    ],
  };
}

/**
 * The SDK options for one explanation: the orchestrator on Haiku, since it only passes
 * the work along in order, with only the Agent tool; the three subagents, the knowledge
 * server and the hooks; EXPLAINER_LIMITS' turns and dollars, and `abortController` to
 * stop it at the deadline. The SDK's process gets only PATH, HOME, TMPDIR and
 * ANTHROPIC_API_KEY.
 */
export function explainerOptions(
  trace: TraceEntry[],
  abortController: AbortController = new AbortController(),
): Options {
  return {
    model: "haiku",
    systemPrompt: ORCHESTRATOR_PROMPT,
    agents: AGENTS,
    tools: [AGENT_TOOL],
    allowedTools: [AGENT_TOOL, ...KNOWLEDGE_TOOLS],
    mcpServers: { [KNOWLEDGE_SERVER]: knowledgeServer() },
    hooks: explainerHooks(trace),
    maxTurns: EXPLAINER_LIMITS.maxTurns,
    maxBudgetUsd: EXPLAINER_LIMITS.maxBudgetUsd,
    abortController,
    // No user or project settings: only what is set here.
    settingSources: [],
    // Only what the SDK's process needs, so no other server secret reaches it.
    env: config.agentEnv,
  };
}

/**
 * A run that didn't end as the workflow says: an SDK error (turns, budget, the
 * deadline), no result at all, or text that starts with neither APPROVED nor NOT
 * APPROVED. `trace` holds what happened up to then.
 */
export class ExplainerError extends Error {
  override name = "ExplainerError";
  constructor(
    message: string,
    readonly trace: TraceEntry[],
  ) {
    super(message);
  }
}

/** The two endings the workflow allows. */
const ENDING = /^(?:APPROVED|NOT APPROVED)\b/;

/** What an explanation ends with, and the trace of how it got there. */
export type Explanation = { text: string; trace: TraceEntry[] };

/**
 * Explains `question` from the company policies with the three agents. The text starts
 * with APPROVED and the reply, or NOT APPROVED, the latest draft and the edits left.
 * Throws an ExplainerError for a run that ends any other way.
 */
export async function explain(question: string): Promise<Explanation> {
  const trace: TraceEntry[] = [];
  const abortController = new AbortController();
  const deadline = setTimeout(
    () => abortController.abort(),
    EXPLAINER_LIMITS.timeMs,
  );
  let text: string | undefined;
  let failure: string | undefined;
  try {
    for await (const message of query({
      prompt: question,
      options: explainerOptions(trace, abortController),
    })) {
      if (message.type === "result") {
        if (message.subtype === "success") text = message.result;
        else failure = message.subtype;
      }
    }
  } finally {
    clearTimeout(deadline);
  }
  if (failure) {
    throw new ExplainerError(`The explanation failed: ${failure}.`, trace);
  }
  if (text === undefined) {
    throw new ExplainerError("The explanation ended without a result.", trace);
  }
  if (!ENDING.test(text.trimStart())) {
    throw new ExplainerError(
      "The explanation ended with neither APPROVED nor NOT APPROVED.",
      trace,
    );
  }
  return { text, trace };
}
