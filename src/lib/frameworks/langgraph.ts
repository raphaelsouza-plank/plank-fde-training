import "server-only";

import { randomUUID } from "node:crypto";

import { ChatAnthropic } from "@langchain/anthropic";
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import {
  Annotation,
  END,
  MemorySaver,
  messagesStateReducer,
  START,
  StateGraph,
  type BaseCheckpointSaver,
} from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";

// Relative `.ts` imports, not `@/`, so plain Node can load this module for the scripts.
import type { Embedder } from "../embeddings.ts";
import type { Finding } from "../investigate.ts";
import { parametersOf, runTool, type CallUsage } from "../providers.ts";
import {
  MAX_STEPS,
  RESEARCHER_INSTRUCTIONS,
  researchResult,
  type ResearchResult,
  type ResearchToolCall,
  type Topic,
} from "./researcher.ts";
import { Notebook, researchTools } from "./tools.ts";

/**
 * The researcher on LangGraph: a graph of 4 nodes over the shared research tools, with
 * a checkpointer that saves the state after every node, so a run killed midway resumes
 * from the last node saved instead of starting again.
 *
 *     START → plan → research ⇄ tools
 *                    research → write → END   (no report yet, or no steps left)
 *                    research → END           (the report is written)
 *
 * The findings, the report, the tool calls, the steps and the usage live in the state,
 * each with a reducer, never in a notebook that outlives a node: the tools node runs
 * the tools against a notebook of its own and returns what they saved.
 */

/** Output tokens one model call may spend at most, as in the agent loop. */
const MAX_OUTPUT_TOKENS = 4_000;

/** A tool as the model is told about it. */
export type ToolSpec = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
};

/**
 * One model call: the messages, the tools it may call and, with `force`, the one it
 * must call. `anthropicModel` is the real one; tests pass a scripted one.
 */
export type ResearchModel = (request: {
  messages: BaseMessage[];
  tools: ToolSpec[];
  force?: string;
}) => Promise<AIMessage>;

/** Claude through `@langchain/anthropic`, with the key from config. */
export function anthropicModel(model: string, apiKey: string): ResearchModel {
  const chat = new ChatAnthropic({
    model,
    apiKey,
    maxTokens: MAX_OUTPUT_TOKENS,
  });
  return ({ messages, tools, force }) =>
    (tools.length > 0
      ? chat.bindTools(tools, force ? { tool_choice: force } : {})
      : chat
    ).invoke(messages);
}

const concat = <T>(left: T[], right: T[]) => [...left, ...right];

function addUsage(left: CallUsage, right: CallUsage): CallUsage {
  const add = (a?: number, b?: number) => (a ?? 0) + (b ?? 0);
  return {
    inputTokens: add(left.inputTokens, right.inputTokens),
    outputTokens: add(left.outputTokens, right.outputTokens),
    inputTokenDetails: {
      cacheReadTokens: add(
        left.inputTokenDetails?.cacheReadTokens,
        right.inputTokenDetails?.cacheReadTokens,
      ),
      cacheWriteTokens: add(
        left.inputTokenDetails?.cacheWriteTokens,
        right.inputTokenDetails?.cacheWriteTokens,
      ),
    },
  };
}

/**
 * The graph's state. No field shares a node's name (LangGraph refuses that), so the
 * plan has no field: the plan node folds it into the question's message.
 */
export const ResearchState = Annotation.Root({
  /** The topic's id, so a thread can't be resumed for another topic. */
  topic: Annotation<string>,
  messages: Annotation<BaseMessage[]>({
    reducer: messagesStateReducer,
    default: () => [],
  }),
  findings: Annotation<Finding[]>({ reducer: concat, default: () => [] }),
  report: Annotation<string | null>({
    reducer: (_, next) => next,
    default: () => null,
  }),
  toolCalls: Annotation<ResearchToolCall[]>({
    reducer: concat,
    default: () => [],
  }),
  /** Model calls made, every node's summed, so a resumed run counts the earlier ones. */
  steps: Annotation<number>({ reducer: (a, b) => a + b, default: () => 0 }),
  usage: Annotation<CallUsage>({ reducer: addUsage, default: () => ({}) }),
});
type State = typeof ResearchState.State;

const PLAN_PROMPT =
  "You plan research in the company's knowledge base. In a few short lines, say which " +
  "searches you will run and what you need to find to answer the question. Don't " +
  "answer it yet.";

/**
 * Throws unless `messages` end with a user turn: a human message, or a tool result,
 * which the API sends as a user turn. Ending on the assistant's turn would be a
 * prefill, which Haiku 5.5 rejects with a 400.
 */
export function assertEndsWithUser(messages: BaseMessage[]): void {
  const last = messages.at(-1)?.type;
  if (last !== "human" && last !== "tool") {
    throw new Error(
      `A model call must end with a user message, not ${last ?? "nothing"}: it would be sent as a prefill.`,
    );
  }
}

/** A model reply's tokens, in the shape costOf prices. */
function usageOf(reply: AIMessage): CallUsage {
  const usage = reply.usage_metadata;
  return {
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
    inputTokenDetails: {
      cacheReadTokens: usage?.input_token_details?.cache_read ?? 0,
      cacheWriteTokens: usage?.input_token_details?.cache_creation ?? 0,
    },
  };
}

/** The findings, numbered, each with its source, for the write node's message. */
const listFindings = (findings: Finding[]) =>
  findings.length === 0
    ? "None."
    : findings
        .map((finding, i) => `${i + 1}. ${finding.text} (${finding.source})`)
        .join("\n");

/**
 * The compiled graph: plan, research, tools and write, with one conditional edge out of
 * research. `embedder` is the search tool's (null searches by words).
 */
export function researchGraph({
  model,
  embedder,
  checkpointer,
}: {
  model: ResearchModel;
  embedder: Embedder | null;
  checkpointer: BaseCheckpointSaver;
}) {
  const specs = researchTools(new Notebook(), embedder).map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: parametersOf(tool),
  }));

  /** One model call, refused before it is sent if it would be a prefill. */
  const call = async (
    messages: BaseMessage[],
    tools: ToolSpec[],
    force?: string,
  ) => {
    assertEndsWithUser(messages);
    const reply = await model({ messages, tools, force });
    return { reply, steps: 1, usage: usageOf(reply) };
  };

  /** Runs a reply's tool calls on a notebook of their own and returns what they saved. */
  const runCalls = async (reply: AIMessage) => {
    const notebook = new Notebook();
    const tools = researchTools(notebook, embedder);
    const messages: ToolMessage[] = [];
    const toolCalls: ResearchToolCall[] = [];
    for (const toolCall of reply.tool_calls ?? []) {
      const ran = await runTool(tools, toolCall.name, toolCall.args);
      messages.push(
        new ToolMessage({
          tool_call_id: toolCall.id!,
          content: ran.result,
          status: ran.isError ? "error" : "success",
        }),
      );
      toolCalls.push({
        name: toolCall.name,
        input: toolCall.args,
        result: ran.result,
        failed: ran.isError,
      });
    }
    return {
      messages,
      toolCalls,
      findings: notebook.findings,
      ...(notebook.report !== null && { report: notebook.report }),
    };
  };

  return new StateGraph(ResearchState)
    .addNode("plan", async (state: State) => {
      const question = state.messages[0]!;
      const { reply, steps, usage } = await call(
        [new SystemMessage(PLAN_PROMPT), question],
        [],
      );
      const plan = reply.text.trim();
      if (!plan) throw new Error("The plan call returned no text.");
      // Same id, so the reducer replaces the question: the plan rides in its message,
      // which stays the last one, a user turn.
      const withPlan = new HumanMessage({
        id: question.id,
        content: `${question.text}\n\nYour plan:\n${plan}`,
      });
      return { messages: [withPlan], steps, usage };
    })
    .addNode("research", async (state: State) => {
      const { reply, steps, usage } = await call(
        [new SystemMessage(RESEARCHER_INSTRUCTIONS), ...state.messages],
        specs,
      );
      return { messages: [reply], steps, usage };
    })
    .addNode("tools", async (state: State) =>
      runCalls(state.messages.at(-1) as AIMessage),
    )
    .addNode("write", async (state: State) => {
      // Its own two messages, not the conversation, which may end on tool calls the
      // step limit left unrun.
      const { reply, steps, usage } = await call(
        [
          new SystemMessage(RESEARCHER_INSTRUCTIONS),
          new HumanMessage(
            `${state.messages[0]!.text}\n\nYour findings:\n${listFindings(state.findings)}\n\n` +
              "Write the report now with write_report, from these findings only.",
          ),
        ],
        specs.filter((spec) => spec.name === "write_report"),
        "write_report",
      );
      const ran = await runCalls(reply);
      if (ran.report === undefined) {
        throw new Error("The write call didn't write a report.");
      }
      return { report: ran.report, toolCalls: ran.toolCalls, steps, usage };
    })
    .addEdge(START, "plan")
    .addEdge("plan", "research")
    .addConditionalEdges(
      "research",
      (state: State) => {
        const last = state.messages.at(-1) as AIMessage;
        // Room for one more research call and the write call after it.
        if (last.tool_calls?.length && state.steps + 2 <= MAX_STEPS) {
          return "tools";
        }
        return state.report === null ? "write" : END;
      },
      ["tools", "write", END],
    )
    .addEdge("tools", "research")
    .addEdge("write", END)
    .compile({ checkpointer });
}

const isPostgres = (url: string | null): url is string =>
  url !== null && /^postgres(ql)?:\/\//.test(url);

/** PostgresSaver for a postgres:// DATABASE_URL, so runs outlive the process; else MemorySaver. */
export function checkpointerFor(
  databaseUrl: string | null,
): BaseCheckpointSaver {
  return isPostgres(databaseUrl)
    ? PostgresSaver.fromConnString(databaseUrl)
    : new MemorySaver();
}

/**
 * The run's thread: `thread` to resume one, which needs a Postgres checkpointer, or a
 * new id. Throws for a thread without a postgres:// DATABASE_URL, whose checkpoints
 * would be gone with the process.
 */
export function threadFor(
  thread: string | undefined,
  databaseUrl: string | null,
): string {
  if (thread === undefined) return randomUUID();
  if (!isPostgres(databaseUrl)) {
    throw new Error(
      "--thread resumes a run from Postgres: set DATABASE_URL to a postgres:// URL. Without it, checkpoints are kept in memory and end with the process.",
    );
  }
  return thread;
}

/**
 * Runs `topic` on thread `thread`: from the start when the thread is new, otherwise
 * from the last node its checkpointer saved. Throws before any model call when the
 * thread belongs to another topic.
 */
export async function runLangGraph({
  topic,
  thread,
  model,
  modelId,
  embedder,
  checkpointer,
}: {
  topic: Topic;
  thread: string;
  model: ResearchModel;
  modelId: string;
  embedder: Embedder | null;
  checkpointer: BaseCheckpointSaver;
}): Promise<ResearchResult> {
  const started = Date.now();
  // Creates the checkpoint tables the first time; MemorySaver has no setup().
  if (checkpointer instanceof PostgresSaver) await checkpointer.setup();
  const graph = researchGraph({ model, embedder, checkpointer });
  const config = { configurable: { thread_id: thread } };

  const saved = (await graph.getState(config)).values as Partial<State>;
  if (saved.topic !== undefined && saved.topic !== topic.id) {
    throw new Error(
      `The thread "${thread}" is for the topic "${saved.topic}", not "${topic.id}".`,
    );
  }
  const state = (await graph.invoke(
    saved.topic === undefined
      ? { topic: topic.id, messages: [new HumanMessage(topic.question)] }
      : null,
    config,
  )) as State;

  const notebook = new Notebook();
  notebook.findings = state.findings;
  notebook.report = state.report;
  return researchResult({
    model: modelId,
    notebook,
    toolCalls: state.toolCalls,
    steps: state.steps,
    usage: state.usage,
    milliseconds: Date.now() - started,
  });
}
