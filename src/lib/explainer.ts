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
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";

// Relative `.ts` imports, not `@/`, so plain Node can load this module too.
import { customer } from "./customer.ts";
import { config } from "./config.ts";
import { knowledgeTools } from "./knowledge-tools.ts";
import { runTool } from "./providers.ts";
import type { Tool } from "./tools.ts";

/**
 * The explainer: a question about the customer's policies answered by three agents on the
 * Claude Agent SDK. An orchestrator runs a researcher, which lists sourced facts from
 * the policies, a writer, which drafts the reply from those facts, and an editor, which
 * checks every claim traces to a fact. Hooks keep every subagent in the foreground,
 * check each one's output in code, and record a trace of every call and handoff.
 */

/** The in-process MCP server the knowledge tools are served over, by this name. */
export const KNOWLEDGE_SERVER = "knowledge";

/** The SDK's name for each knowledge tool: `mcp__<server>__<tool>`. */
export const KNOWLEDGE_TOOLS = [
  `mcp__${KNOWLEDGE_SERVER}__find`,
  `mcp__${KNOWLEDGE_SERVER}__ls`,
  `mcp__${KNOWLEDGE_SERVER}__cat`,
  `mcp__${KNOWLEDGE_SERVER}__grep`,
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
  // Bounds the orchestrator the way runAgent's step limit bounds its loop.
  maxTurns: 24,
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

/** The knowledge tools over every section (find, ls, cat, grep) as SDK tools. */
export function sdkKnowledgeTools() {
  return knowledgeTools().map(asSdkTool);
}

/** The knowledge tools, served to the SDK in this process. */
export function knowledgeServer() {
  return createSdkMcpServer({
    name: KNOWLEDGE_SERVER,
    version: "1.0.0",
    tools: sdkKnowledgeTools(),
  });
}

/**
 * The three subagents, each on the model its work needs: the researcher reads and
 * lists, which Haiku is fast and cheap enough for; writing and judging get Sonnet.
 */
export const AGENTS = {
  researcher: {
    description:
      "Finds the facts that answer a question in the knowledge base, each with its source.",
    model: "haiku",
    tools: KNOWLEDGE_TOOLS,
    disallowedTools: DENIED_TOOLS,
    prompt: [
      `You are the researcher. Find the facts in ${customer.name}'s knowledge base that answer the question you are given, and nothing else.`,
      "Search the knowledge base with find first, then read the paths that look right with cat (a whole document, or path#heading for one part). Use ls to browse and grep for an exact amount or phrase when find isn't enough.",
      'Answer with only the list of facts, one per line, each starting with "- ". End every fact with its source in brackets, the document\'s path, for example:',
      "- A support agent can approve a refund of up to $200 alone. [policies/refunds]",
      "Never list a fact you didn't read in a document. If the knowledge base doesn't answer the question, say so in one line instead of a list.",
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
export const ORCHESTRATOR_PROMPT = `You are the orchestrator of ${customer.assistant}'s explainer. You answer an employee's question about ${customer.name}'s policies by running three agents with the Agent tool, one at a time, and you never answer from your own knowledge.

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
          "in brackets, such as [policies/refunds], and to leave out any fact it can't source.",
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
  onEntry?: (entry: TraceEntry) => void,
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
      // The name comes from the model: keep it only when it is one of the agents.
      if (handoff) {
        entry.handoff = Object.hasOwn(AGENTS, handoff)
          ? handoff
          : "an unknown agent";
      }
    }
    trace.push(entry);
    onEntry?.(entry);
    return {};
  };
}

/**
 * The hooks, wired to their events: foreground and guardrail on Agent only,
 * researcherOnly on the knowledge tools, and record on every tool.
 */
export function explainerHooks(
  trace: TraceEntry[],
  onEntry?: (entry: TraceEntry) => void,
): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const recorder = record(trace, undefined, onEntry);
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

/** A model alias the SDK takes, such as "haiku" or "sonnet". */
export type ExplainerModel = "haiku" | "sonnet" | "opus" | "fable";

/** The agents, each on `model` when one is given, else on its own. */
export function agentsOn(
  model?: ExplainerModel,
): Record<ExplainerAgent, AgentDefinition> {
  if (!model) return AGENTS;
  return Object.fromEntries(
    Object.entries(AGENTS).map(([name, agent]) => [name, { ...agent, model }]),
  ) as Record<ExplainerAgent, AgentDefinition>;
}

/**
 * The SDK options for one explanation: the orchestrator on Haiku, since it only passes
 * the work along in order, with only the Agent tool; the three subagents (all on `model`
 * when one is given), the knowledge server and the hooks; EXPLAINER_LIMITS' turns and
 * dollars, and `abortController` to stop it at the deadline.
 *
 * The SDK's process gets only PATH, HOME, TMPDIR, USER and LOGNAME (`config.agentEnv`), no
 * ANTHROPIC_API_KEY, so it runs on the Claude Code sign-in on this machine and its cost
 * comes out of that subscription's usage. Like the claude provider, it is for local use.
 */
export function explainerOptions(
  trace: TraceEntry[],
  abortController: AbortController = new AbortController(),
  options: {
    model?: ExplainerModel;
    onEntry?: (entry: TraceEntry) => void;
  } = {},
): Options {
  return {
    model: "haiku",
    systemPrompt: ORCHESTRATOR_PROMPT,
    agents: agentsOn(options.model),
    tools: [AGENT_TOOL],
    allowedTools: [AGENT_TOOL, ...KNOWLEDGE_TOOLS],
    mcpServers: { [KNOWLEDGE_SERVER]: knowledgeServer() },
    hooks: explainerHooks(trace, options.onEntry),
    maxTurns: EXPLAINER_LIMITS.maxTurns,
    maxBudgetUsd: EXPLAINER_LIMITS.maxBudgetUsd,
    abortController,
    // No user or project settings: only what is set here.
    settingSources: [],
    // Only what the SDK's process needs: no API key and no other server secret.
    env: config.agentEnv,
  };
}

/** What a run spent, as the SDK reports it: dollars and orchestrator turns. */
export type RunTotals = { cost: number; turns: number };

/**
 * A run that didn't end as the workflow says: an SDK error (turns, budget, the
 * deadline), no result at all, or text that starts with neither APPROVED nor NOT
 * APPROVED. `trace` holds what happened up to then, and `cost` and `turns` what it
 * spent, when the SDK reported them.
 */
export class ExplainerError extends Error {
  override name = "ExplainerError";
  // Plain fields, not parameter properties, which plain Node's type stripping can't run.
  readonly trace: TraceEntry[];
  readonly totals: RunTotals;
  constructor(
    message: string,
    trace: TraceEntry[],
    totals: RunTotals = { cost: 0, turns: 0 },
  ) {
    super(message);
    this.trace = trace;
    this.totals = totals;
  }
}

/** An SDK error that means Claude Code has no usable sign-in. */
const SIGN_IN =
  /not logged in|\/login|invalid api key|authentication|unauthori[sz]ed|\b401\b/i;
const SIGN_IN_HINT =
  " Sign in to Claude Code on this machine: run `claude` and use /login, or set " +
  "CLAUDE_CODE_OAUTH_TOKEN to a token from `claude setup-token`.";

/** The two endings the workflow allows, and what follows on the next lines. */
// Markdown around the verdict (**APPROVED**, # NOT APPROVED) is allowed.
const ENDING =
  /^[\s*#_>`]*(APPROVED|NOT APPROVED)\b[*_`]*[ \t]*:?[ \t]*\n?([\s\S]*)$/;

/** What an explanation ends with, the trace of how it got there and what it cost. */
export type Explanation = {
  /** True when the editor approved the reply. */
  approved: boolean;
  /** The approved reply, or the latest draft and the edits left, for a person to finish. */
  reply: string;
  trace: TraceEntry[];
  /** The SDK's estimated cost in dollars: subscription usage, not API credit. */
  cost: number;
  /** The orchestrator's turns. */
  turns: number;
};

/** What `explain` tells its caller as the run goes. */
export type ExplainEvents = {
  /** Each tool call and handoff, as the record hook traces it. */
  trace?: (entry: TraceEntry) => void;
  /** Each piece of text an agent writes, with the agent that wrote it. */
  text?: (text: string, agent: string) => void;
};

/** Runs the SDK: its `query` by default, a scripted generator in tests. */
export type ExplainerRun = (params: {
  prompt: string;
  options: Options;
}) => AsyncIterable<SDKMessage>;

/**
 * Explains `question` from the customer's policies with the three agents, telling `on` each
 * traced step and each piece of text as it happens. `run` is the SDK's `query` unless a
 * test passes its own, and `model` puts every agent on one model, such as Haiku. Throws
 * an ExplainerError for a run that ends any other way than APPROVED or NOT APPROVED.
 */
export async function explain(
  question: string,
  on: ExplainEvents = {},
  run: ExplainerRun = query,
  model?: ExplainerModel,
): Promise<Explanation> {
  const trace: TraceEntry[] = [];
  const abortController = new AbortController();
  const deadline = setTimeout(
    () => abortController.abort(),
    EXPLAINER_LIMITS.timeMs,
  );
  let text: string | undefined;
  let failure: string | undefined;
  let totals: RunTotals = { cost: 0, turns: 0 };
  try {
    // Inside the try: options refuse to build outside local use.
    const options = explainerOptions(trace, abortController, {
      model,
      onEntry: on.trace,
    });
    for await (const message of run({ prompt: question, options })) {
      if (message.type === "assistant") {
        const agent = agentFor(message.parent_tool_use_id, trace);
        for (const block of message.message.content) {
          if (block.type === "text" && block.text.trim()) {
            on.text?.(block.text, agent);
          }
        }
      }
      if (message.type === "result") {
        totals = { cost: message.total_cost_usd, turns: message.num_turns };
        if (message.subtype === "success") text = message.result;
        else failure = message.subtype;
      }
    }
  } catch (error) {
    const message = (error as Error).message;
    throw new ExplainerError(
      `The explanation failed: ${message}${SIGN_IN.test(message) ? SIGN_IN_HINT : ""}`,
      trace,
      totals,
    );
  } finally {
    clearTimeout(deadline);
  }
  if (failure) {
    throw new ExplainerError(
      `The explanation failed: ${failure}.`,
      trace,
      totals,
    );
  }
  if (text === undefined) {
    throw new ExplainerError(
      "The explanation ended without a result.",
      trace,
      totals,
    );
  }
  const ending = ENDING.exec(text.trim());
  if (!ending) {
    throw new ExplainerError(
      "The explanation ended with neither APPROVED nor NOT APPROVED.",
      trace,
      totals,
    );
  }
  return {
    approved: ending[1] === "APPROVED",
    reply: ending[2]!.trim(),
    trace,
    ...totals,
  };
}

/** The agent that wrote a message: the subagent its Agent call ran, or the orchestrator. */
function agentFor(parentToolUseId: string | null, trace: TraceEntry[]): string {
  if (!parentToolUseId) return "orchestrator";
  const call = trace.find(
    (entry) => entry.toolUseId === parentToolUseId && entry.handoff,
  );
  return call?.handoff ?? "subagent";
}

/** One trace entry as a terminal line: its time, the agent and what it did. */
export function formatTraceEntry(entry: TraceEntry): string {
  const time = entry.time.slice(11, 19);
  if (entry.tool === AGENT_TOOL && entry.handoff) {
    return entry.event === "PreToolUse"
      ? `${time} ${entry.agent} → ${entry.handoff}`
      : `${time} ${entry.handoff} → ${entry.agent}`;
  }
  const tool = entry.tool.replace(`mcp__${KNOWLEDGE_SERVER}__`, "");
  return entry.event === "PreToolUse"
    ? `${time} ${entry.agent} · ${tool}`
    : `${time} ${entry.agent} · ${tool} done`;
}

/**
 * How `pnpm explain` ends: the editor's verdict, the reply (or the latest draft and the
 * edits left) and what the run spent, in subscription usage.
 */
export function formatExplanation(explanation: Explanation): string {
  return [
    explanation.approved ? "APPROVED" : "NOT APPROVED, for a person to finish",
    "",
    explanation.reply,
    "",
    `${explanation.turns} turns, $${explanation.cost.toFixed(4)} of Claude Code subscription usage`,
  ].join("\n");
}
