import type {
  HookInput,
  Options,
  SDKMessage,
  SyncHookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EXPLAINER_LIMITS,
  explain,
  ExplainerError,
  formatExplanation,
  formatTraceEntry,
  MAX_REVISIONS,
  type ExplainerRun,
  type TraceEntry,
} from "./explainer";

/** One subagent run in a script: the agent, the tools it calls and what it returns. */
type Step = {
  agent: "researcher" | "writer" | "editor";
  tools?: { name: string; input: unknown }[];
  output: string;
};

/** What a scripted run saw: the options it got and each hook's answer to an Agent call. */
type Seen = {
  options?: Options;
  agentInputs: Record<string, unknown>[];
  blocks: string[];
};

const BASE = { session_id: "s", transcript_path: "/tmp/t.jsonl", cwd: "/tmp" };
const signal = { signal: new AbortController().signal };

/** Runs every hook the options register for `event` whose matcher fits the tool. */
async function fire(
  options: Options,
  input: HookInput & { tool_name: string },
  toolUseId: string,
): Promise<SyncHookJSONOutput[]> {
  const outputs: SyncHookJSONOutput[] = [];
  for (const matcher of options.hooks?.[input.hook_event_name] ?? []) {
    if (
      matcher.matcher &&
      !new RegExp(`^(?:${matcher.matcher})$`).test(input.tool_name)
    ) {
      continue;
    }
    for (const hook of matcher.hooks) {
      outputs.push(
        (await hook(input, toolUseId, signal)) as SyncHookJSONOutput,
      );
    }
  }
  return outputs;
}

/**
 * A scripted run in place of the SDK's query: for each step it runs the explainer's real
 * hooks around an Agent call and the subagent's tool calls, as the SDK would, and yields
 * the subagent's text; then it ends with `result`.
 */
function scripted(
  steps: Step[],
  result: Record<string, unknown>,
  seen: Seen,
): ExplainerRun {
  return async function* ({ options }) {
    seen.options = options;
    let id = 0;
    for (const step of steps) {
      const callId = `toolu_${id++}`;
      const agentInput = {
        description: `Run the ${step.agent}`,
        prompt: "…",
        subagent_type: step.agent,
        run_in_background: true,
      };
      for (const output of await fire(
        options,
        {
          ...BASE,
          hook_event_name: "PreToolUse",
          tool_name: "Agent",
          tool_input: agentInput,
          tool_use_id: callId,
        },
        callId,
      )) {
        const specific = output.hookSpecificOutput as
          { updatedInput?: Record<string, unknown> } | undefined;
        if (specific?.updatedInput)
          seen.agentInputs.push(specific.updatedInput);
      }
      for (const call of step.tools ?? []) {
        const toolId = `toolu_${id++}`;
        for (const event of ["PreToolUse", "PostToolUse"] as const) {
          await fire(
            options,
            {
              ...BASE,
              hook_event_name: event,
              tool_name: call.name,
              tool_input: call.input,
              tool_response: "…",
              tool_use_id: toolId,
              agent_id: "agent-1",
              agent_type: step.agent,
            } as HookInput & { tool_name: string },
            toolId,
          );
        }
      }
      yield {
        type: "assistant",
        parent_tool_use_id: callId,
        message: { content: [{ type: "text", text: step.output }] },
      } as unknown as SDKMessage;
      for (const output of await fire(
        options,
        {
          ...BASE,
          hook_event_name: "PostToolUse",
          tool_name: "Agent",
          tool_input: agentInput,
          tool_response: {
            status: "completed",
            content: [{ type: "text", text: step.output }],
          },
          tool_use_id: callId,
        },
        callId,
      )) {
        if (output.decision === "block") seen.blocks.push(output.reason ?? "");
      }
    }
    yield { type: "result", ...result } as unknown as SDKMessage;
  };
}

const QUESTION = "Why was my refund only $200 when I paid $250?";

const FACTS = `- A support agent can approve a refund of up to $200 alone. [policy:refunds]
- Refunds over $200 need a team lead's approval. [policy:refunds]`;

const RESEARCH: Step = {
  agent: "researcher",
  tools: [
    {
      name: "mcp__knowledge__search_knowledge_base",
      input: { query: "refund limit" },
    },
    { name: "mcp__knowledge__read_policy", input: { slug: "refunds" } },
  ],
  output: FACTS,
};

const DRAFT =
  "Support agents can refund up to $200 on their own; the other $50 needs a team lead.";

function freshSeen(): Seen {
  return { agentInputs: [], blocks: [] };
}

/** The handoffs in a trace, in order: who handed work to whom. */
const handoffs = (trace: TraceEntry[]) =>
  trace
    .filter((entry) => entry.event === "PreToolUse" && entry.handoff)
    .map((entry) => entry.handoff);

afterEach(() => {
  vi.useRealTimers();
});

describe("explain, end to end with a scripted run", () => {
  it("approved: researcher, writer, editor, and the approved reply with its cost and turns", async () => {
    const seen = freshSeen();
    const traced: string[] = [];
    const texts: [string, string][] = [];

    const explanation = await explain(
      QUESTION,
      {
        trace: (entry) => traced.push(formatTraceEntry(entry)),
        text: (text, agent) => texts.push([agent, text]),
      },
      scripted(
        [
          RESEARCH,
          { agent: "writer", output: DRAFT },
          { agent: "editor", output: "APPROVED" },
        ],
        {
          subtype: "success",
          result: `APPROVED\n${DRAFT}`,
          total_cost_usd: 0.0123,
          num_turns: 7,
        },
        seen,
      ),
    );

    expect(explanation).toMatchObject({
      approved: true,
      reply: DRAFT,
      cost: 0.0123,
      turns: 7,
    });
    expect(explanation.reply).toContain("200");
    expect(handoffs(explanation.trace)).toEqual([
      "researcher",
      "writer",
      "editor",
    ]);
    // The researcher's own tool calls are traced under its name.
    expect(explanation.trace).toContainEqual(
      expect.objectContaining({
        agent: "researcher",
        tool: "mcp__knowledge__read_policy",
      }),
    );
    // foreground kept every subagent in the foreground; guardrail let all through.
    expect(seen.agentInputs.map((input) => input.run_in_background)).toEqual([
      false,
      false,
      false,
    ]);
    expect(seen.blocks).toEqual([]);
    // Each step reached the caller as it happened, and each text with its agent.
    expect(traced[0]).toMatch(/^\d\d:\d\d:\d\d orchestrator → researcher$/);
    expect(traced).toContainEqual(
      expect.stringMatching(/ researcher · read_policy$/),
    );
    expect(texts.map(([agent]) => agent)).toEqual([
      "researcher",
      "writer",
      "editor",
    ]);
  });

  it("not approved: after the most revisions allowed, the latest draft and the edits left come back unapproved", async () => {
    const seen = freshSeen();
    const revise = "REVISE\n1. Say who approves the other $50.";
    const ending = `${DRAFT}\n\nEdits left:\n1. Say who approves the other $50.`;

    const explanation = await explain(
      QUESTION,
      {},
      scripted(
        [
          RESEARCH,
          { agent: "writer", output: DRAFT },
          { agent: "editor", output: revise },
          { agent: "writer", output: DRAFT },
          { agent: "editor", output: revise },
          { agent: "writer", output: DRAFT },
          { agent: "editor", output: revise },
        ],
        {
          subtype: "success",
          result: `NOT APPROVED\n${ending}`,
          total_cost_usd: 0.02,
          num_turns: 15,
        },
        seen,
      ),
    );

    expect(explanation).toMatchObject({
      approved: false,
      reply: ending,
      turns: 15,
    });
    expect(handoffs(explanation.trace)).toEqual([
      "researcher",
      "writer",
      "editor",
      "writer",
      "editor",
      "writer",
      "editor",
    ]);
    // The script runs the writer as often as the workflow allows: the first draft and
    // MAX_REVISIONS revisions. The parsing of NOT APPROVED is what this case checks;
    // the limit itself lives in the orchestrator's prompt.
    expect(
      handoffs(explanation.trace).filter((agent) => agent === "writer"),
    ).toHaveLength(MAX_REVISIONS + 1);
    expect(seen.blocks).toEqual([]);
  });

  it("error: a researcher blocked for unsourced facts until the turns run out throws, with its trace", async () => {
    const seen = freshSeen();
    const unsourced = {
      agent: "researcher" as const,
      output: "- Refunds stop at $200.",
    };

    const failure = await explain(
      QUESTION,
      {},
      scripted(
        [unsourced, unsourced],
        {
          subtype: "error_max_turns",
          errors: [],
          total_cost_usd: 0.004,
          num_turns: 24,
        },
        seen,
      ),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ExplainerError);
    const error = failure as ExplainerError;
    expect(error.message).toContain("error_max_turns");
    expect(error.totals).toEqual({ cost: 0.004, turns: 24 });
    expect(handoffs(error.trace)).toEqual(["researcher", "researcher"]);
    // The guardrail blocked both researcher outputs and said to run it again.
    expect(seen.blocks).toHaveLength(2);
    expect(seen.blocks[0]).toContain("Run the researcher again");
  });
});

describe("the terminal lines", () => {
  it("prints handoffs, tool calls and the ending as pnpm explain shows them", () => {
    const at = "2026-12-14T12:00:05.000Z";
    expect(
      formatTraceEntry({
        time: at,
        event: "PreToolUse",
        agent: "orchestrator",
        tool: "Agent",
        toolUseId: "t1",
        handoff: "writer",
      }),
    ).toBe("12:00:05 orchestrator → writer");
    expect(
      formatTraceEntry({
        time: at,
        event: "PostToolUse",
        agent: "orchestrator",
        tool: "Agent",
        toolUseId: "t1",
        handoff: "writer",
      }),
    ).toBe("12:00:05 writer → orchestrator");
    expect(
      formatTraceEntry({
        time: at,
        event: "PreToolUse",
        agent: "researcher",
        tool: "mcp__knowledge__read_policy",
        toolUseId: "t2",
      }),
    ).toBe("12:00:05 researcher · read_policy");

    expect(
      formatExplanation({
        approved: true,
        reply: "Up to $200.",
        trace: [],
        cost: 0.0123,
        turns: 7,
      }),
    ).toBe(
      "APPROVED\n\nUp to $200.\n\n7 turns, $0.0123 of Claude Code subscription usage",
    );
    expect(
      formatExplanation({
        approved: false,
        reply: "Draft",
        trace: [],
        cost: 0,
        turns: 15,
      }),
    ).toMatch(/^NOT APPROVED, for a person to finish\n\nDraft/);
  });
});

describe("explain", () => {
  it("puts every agent on the given model, and leaves their own models without one", async () => {
    const seen = freshSeen();
    const run = scripted(
      [],
      {
        subtype: "success",
        result: "APPROVED\nOk.",
        total_cost_usd: 0,
        num_turns: 1,
      },
      seen,
    );

    await explain(QUESTION, {}, run, "haiku");
    expect(
      Object.values(seen.options!.agents!).map((agent) => agent.model),
    ).toEqual(["haiku", "haiku", "haiku"]);
    expect(seen.options!.maxTurns).toBe(24);

    await explain(QUESTION, {}, run);
    expect(
      Object.values(seen.options!.agents!).map((agent) => agent.model),
    ).toEqual(["haiku", "sonnet", "sonnet"]);
  });

  it("says how to sign in when Claude Code isn't signed in", async () => {
    const failure = await explain(QUESTION, {}, async function* () {
      throw new Error(
        "Claude Code returned an error result: Not logged in · Please run /login",
      );
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ExplainerError);
    expect((failure as Error).message).toContain("Not logged in");
    expect((failure as Error).message).toContain(
      "run `claude` and use /login, or set CLAUDE_CODE_OAUTH_TOKEN",
    );
  });

  it("refuses to run in production, before the SDK starts", async () => {
    vi.stubEnv("NODE_ENV", "production");
    let started = false;
    const failure = await explain(QUESTION, {}, async function* () {
      started = true;
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ExplainerError);
    expect((failure as Error).message).toContain("local use only");
    expect(started).toBe(false);
    vi.unstubAllEnvs();
  });

  it("reads the verdict through markdown around it", async () => {
    for (const [result, approved] of [
      ["**APPROVED**\nUp to $200.", true],
      ["# NOT APPROVED\nUp to $200.", false],
      ["\n\n  APPROVED:\nUp to $200.", true],
    ] as const) {
      const explanation = await explain(QUESTION, {}, async function* () {
        yield {
          type: "result",
          subtype: "success",
          result,
          total_cost_usd: 0,
          num_turns: 1,
        } as unknown as SDKMessage;
      });
      expect(explanation).toMatchObject({ approved, reply: "Up to $200." });
    }
  });

  it("throws for a run with no result, or one that ends neither way", async () => {
    const seen = freshSeen();
    await expect(explain(QUESTION, {}, async function* () {})).rejects.toThrow(
      "ended without a result",
    );

    await expect(
      explain(
        QUESTION,
        {},
        scripted(
          [],
          {
            subtype: "success",
            result: "Up to $200, I think.",
            total_cost_usd: 0,
            num_turns: 1,
          },
          seen,
        ),
      ),
    ).rejects.toThrow("neither APPROVED nor NOT APPROVED");
  });

  it("aborts the run at the deadline, which throws an ExplainerError with the trace", async () => {
    vi.useFakeTimers();
    const run: ExplainerRun = async function* ({ options }) {
      await new Promise<void>((resolve) =>
        options.abortController!.signal.addEventListener("abort", () =>
          resolve(),
        ),
      );
      // The SDK ends an aborted run by throwing, not with a result.
      throw Object.assign(new Error("The operation was aborted"), {
        name: "AbortError",
      });
      yield* [];
    };

    const pending = explain(QUESTION, {}, run).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(EXPLAINER_LIMITS.timeMs - 1);
    expect(await Promise.race([pending, "running"])).toBe("running");
    await vi.advanceTimersByTimeAsync(1);

    const failure = await pending;
    expect(failure).toBeInstanceOf(ExplainerError);
    expect((failure as ExplainerError).message).toContain("aborted");
    expect((failure as ExplainerError).trace).toEqual([]);
  });
});
