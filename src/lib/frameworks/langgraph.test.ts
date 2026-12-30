import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { MemorySaver, type BaseCheckpointSaver } from "@langchain/langgraph";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { describe, expect, it } from "vitest";
import { asAdmin } from "@/lib/fixtures/operator";

import { costOf } from "../providers";
import {
  assertEndsWithUser,
  checkpointsFor,
  researchGraph,
  runLangGraph,
  type ResearchModel,
} from "./langgraph";
import { MAX_STEPS, readTopics, type Topic } from "./researcher";

const HAIKU = "claude-haiku-5-5";
const refunds = readTopics().find((topic) => topic.id === "refunds")!;

let ids = 0;
/** A model reply: text, tool calls, and 100 input and 10 output tokens. */
const reply = (text: string, calls: Record<string, unknown> = {}) =>
  new AIMessage({
    content: text,
    tool_calls: Object.entries(calls).map(([name, args]) => ({
      id: `call-${++ids}`,
      name,
      args: args as Record<string, unknown>,
      type: "tool_call" as const,
    })),
    usage_metadata: {
      input_tokens: 100,
      output_tokens: 10,
      total_tokens: 110,
    },
  });

/**
 * A scripted model: each call takes the next step, an Error throws, as a killed process
 * would. Every request is kept.
 */
function scripted(steps: (AIMessage | Error)[]) {
  const requests: Parameters<ResearchModel>[0][] = [];
  const model: ResearchModel = async (request) => {
    requests.push(request);
    const next = steps.shift();
    if (!next) throw new Error("The script ran out.");
    if (next instanceof Error) throw next;
    return next;
  };
  return { model, requests };
}

const FINDING = {
  text: "A support agent can refund up to $200 alone.",
  source: "Refunds",
};
const input = {
  topic: "refunds",
  messages: [new HumanMessage(refunds.question)],
};

/** The graph on a scripted model, checkpointed in memory. */
const graphOf = (model: ResearchModel) =>
  researchGraph({ model, embedder: null, checkpointer: new MemorySaver() });

/** runLangGraph on a scripted model, searching by words. */
const run = (
  topic: Topic,
  thread: string,
  model: ResearchModel,
  checkpointer: BaseCheckpointSaver = new MemorySaver(),
) =>
  runLangGraph({
    topic,
    thread,
    model,
    modelId: HAIKU,
    embedder: null,
    checkpointer,
  });

describe("researchGraph", () => {
  it(
    "resumes after the second research call throws, without redoing the findings",
    asAdmin(async () => {
      const { model, requests } = scripted([
        reply("Search the refunds policy."),
        reply("", {
          search: { query: "refund limit support agent" },
          save_finding: FINDING,
        }),
        new Error("killed"),
        reply("", {
          write_report: { report: "Up to $200 alone (Refunds)." },
        }),
        reply("Done."),
      ]);
      const graph = graphOf(model);
      const config = { configurable: { thread_id: "kill-and-resume" } };

      await expect(graph.invoke(input, config)).rejects.toThrow("killed");
      const stopped = await graph.getState(config);
      expect(stopped.values.findings).toEqual([FINDING]);
      expect(stopped.next).toEqual(["research"]);

      const done = await graph.invoke(null, config);
      expect(done.findings).toEqual([FINDING]);
      expect(done.toolCalls.map((call: { name: string }) => call.name)).toEqual(
        ["search", "save_finding", "write_report"],
      );
      expect(done.report).toBe("Up to $200 alone (Refunds).");
      // plan, research, research (after the resume), research; the killed call saved nothing.
      expect(done.steps).toBe(4);
      for (const request of requests) {
        expect(["human", "tool"]).toContain(request.messages.at(-1)!.type);
      }
    }),
  );

  it(
    "folds the plan into the question's message, which stays a user turn",
    asAdmin(async () => {
      const { model, requests } = scripted([
        reply("Search the refunds policy."),
        reply("", { write_report: { report: "Up to $200 (Refunds)." } }),
        reply("Done."),
      ]);
      const graph = graphOf(model);
      const done = await graph.invoke(input, {
        configurable: { thread_id: "plan" },
      });

      expect(done.messages[0].type).toBe("human");
      expect(done.messages[0].text).toBe(
        `${refunds.question}\n\nYour plan:\nSearch the refunds policy.`,
      );
      // The research call sees the plan in the user message it ends on.
      expect(requests[1]!.messages.at(-1)!.text).toContain("Your plan:");
    }),
  );

  it(
    "writes the report in the write node when research stops without one",
    asAdmin(async () => {
      const { model, requests } = scripted([
        reply("Search."),
        reply("I have what I need."),
        reply("", { write_report: { report: "Up to $200 (Refunds)." } }),
      ]);
      const graph = graphOf(model);
      const done = await graph.invoke(input, {
        configurable: { thread_id: "write" },
      });

      expect(done.report).toBe("Up to $200 (Refunds).");
      expect(requests[2]!.force).toBe("write_report");
      expect(requests[2]!.tools.map((tool) => tool.name)).toEqual([
        "write_report",
      ]);
    }),
  );

  it(
    "makes at most MAX_STEPS model calls, however long research goes on",
    asAdmin(async () => {
      const requests: Parameters<ResearchModel>[0][] = [];
      const model: ResearchModel = async (request) => {
        requests.push(request);
        if (request.force) {
          return reply("", { write_report: { report: "Cut short." } });
        }
        if (request.tools.length === 0) return reply("Search forever.");
        return reply("", { search: { query: "refund" } });
      };
      const graph = graphOf(model);
      const done = await graph.invoke(input, {
        configurable: { thread_id: "steps" },
      });

      expect(requests).toHaveLength(MAX_STEPS);
      expect(done.steps).toBe(MAX_STEPS);
      expect(done.report).toBe("Cut short.");
    }),
  );
});

describe("assertEndsWithUser", () => {
  it("refuses messages that end on the assistant's turn, a prefill", () => {
    expect(() =>
      assertEndsWithUser([new HumanMessage("Q?"), new AIMessage("A")]),
    ).toThrow("A model call must end with a user message, not ai");
    expect(() => assertEndsWithUser([])).toThrow("not nothing");
    expect(() => assertEndsWithUser([new HumanMessage("Q?")])).not.toThrow();
  });
});

describe("runLangGraph", () => {
  it(
    "returns the shared result, priced with costOf",
    asAdmin(async () => {
      const { model } = scripted([
        reply("Search."),
        reply("", { save_finding: FINDING }),
        reply("", { write_report: { report: "Up to $200 (Refunds)." } }),
        reply("Done."),
      ]);
      const result = await run(refunds, "result", model);

      expect(result).toMatchObject({
        model: HAIKU,
        report: "Up to $200 (Refunds).",
        findings: [FINDING],
        steps: 4,
        usage: { inputTokens: 400, outputTokens: 40 },
      });
      expect(result.toolCalls).toHaveLength(2);
      expect(result.dollars).toBe(
        costOf(HAIKU, { inputTokens: 400, outputTokens: 40 }),
      );
      expect(result.milliseconds).toBeGreaterThanOrEqual(0);
    }),
  );

  it(
    "refuses a thread that belongs to another topic before any model call",
    asAdmin(async () => {
      const checkpointer = new MemorySaver();
      const first = scripted([
        reply("Search."),
        reply("", { write_report: { report: "Up to $200 (Refunds)." } }),
        reply("Done."),
      ]);
      await run(refunds, "shared", first.model, checkpointer);

      const second = scripted([reply("never")]);
      const other = readTopics().find((topic) => topic.id === "stolen-laptop")!;
      await expect(
        run(other, "shared", second.model, checkpointer),
      ).rejects.toThrow(
        'The thread "shared" is for the topic "refunds", not "stolen-laptop".',
      );
      expect(second.requests).toHaveLength(0);
    }),
  );
});

describe("checkpointsFor", () => {
  it("checkpoints to Postgres for a postgres:// DATABASE_URL, on the thread given or a new one", async () => {
    const resumed = checkpointsFor("postgresql://u@127.0.0.1:1/db", "abc");
    expect(resumed.checkpointer).toBeInstanceOf(PostgresSaver);
    expect(resumed.thread).toBe("abc");
    await resumed.close();
    const fresh = checkpointsFor("postgres://u@localhost/db");
    expect(fresh.thread).toMatch(/^[0-9a-f-]{36}$/);
    await fresh.close();
  });

  it("checkpoints in memory otherwise, and refuses a thread to resume there", async () => {
    for (const url of [null, "memory://"]) {
      const memory = checkpointsFor(url);
      expect(memory.checkpointer).toBeInstanceOf(MemorySaver);
      await memory.setup();
      await memory.close();
      expect(() => checkpointsFor(url, "abc")).toThrow(
        "--thread resumes a run from Postgres",
      );
    }
  });
});
