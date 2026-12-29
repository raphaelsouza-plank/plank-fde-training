import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { asAdmin } from "@/lib/fixtures/operator";

import {
  AGENTS,
  explainerHooks,
  EXPLAINER_LIMITS,
  explainerOptions,
  foreground,
  guardrail,
  KNOWLEDGE_SERVER,
  KNOWLEDGE_TOOLS,
  knowledgeServer,
  sdkKnowledgeTools,
  MAX_REVISIONS,
  ORCHESTRATOR_PROMPT,
  record,
  researcherOnly,
  reviseWithoutEdits,
  unsourcedFacts,
  type TraceEntry,
} from "./explainer";

const signal = { signal: new AbortController().signal };

const BASE = {
  session_id: "session-1",
  transcript_path: "/tmp/transcript.jsonl",
  cwd: "/tmp",
};

/** A PreToolUse hook input, as the SDK hands it to a hook. */
function pre(toolName: string, toolInput: unknown, agentType?: string) {
  return {
    ...BASE,
    hook_event_name: "PreToolUse",
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "toolu_1",
    ...(agentType ? { agent_type: agentType, agent_id: "agent-1" } : {}),
  } as HookInput;
}

/** A PostToolUse hook input for an Agent call that ran `subagent` and returned `text`. */
function agentReturned(subagent: string, text: string) {
  return {
    ...BASE,
    hook_event_name: "PostToolUse",
    tool_name: "Agent",
    tool_input: { description: "Run it", prompt: "…", subagent_type: subagent },
    tool_response: {
      status: "completed",
      agentId: "agent-1",
      content: [{ type: "text", text }],
    },
    tool_use_id: "toolu_2",
  } as HookInput;
}

const SOURCED = `- A support agent can approve a refund of up to $200 alone. [policies/refunds]
- Refunds over $200 need a team lead's approval. [policies/refunds]`;

describe("foreground", () => {
  it("sets run_in_background: false on an Agent call, keeping the rest of its input", async () => {
    const input = {
      description: "Find the facts",
      prompt: "Can a support agent approve a $250 refund alone?",
      subagent_type: "researcher",
      run_in_background: true,
    };

    const output = await foreground(pre("Agent", input), "toolu_1", signal);

    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { ...input, run_in_background: false },
      },
    });
  });

  it("leaves other tools alone", async () => {
    expect(
      await foreground(
        pre("mcp__knowledge__cat", { path: "policies/refunds" }),
        "toolu_1",
        signal,
      ),
    ).toEqual({});
  });
});

describe("guardrail", () => {
  it("blocks a researcher output with an unsourced fact, telling the orchestrator to run it again", async () => {
    const output = await guardrail(
      agentReturned(
        "researcher",
        `${SOURCED}\n- Managers can approve any refund.`,
      ),
      "toolu_2",
      signal,
    );

    expect(output).toMatchObject({ decision: "block" });
    const reason = (output as { reason: string }).reason;
    expect(reason).toContain("1 fact(s) without a source");
    expect(reason).toContain("- Managers can approve any refund.");
    expect(reason).toContain("Run the researcher again");
  });

  it("lets a researcher output through when every fact has its source", async () => {
    expect(
      await guardrail(agentReturned("researcher", SOURCED), "toolu_2", signal),
    ).toEqual({});
  });

  it("blocks an editor's REVISE without numbered edits, telling the orchestrator to run it again", async () => {
    const output = await guardrail(
      agentReturned(
        "editor",
        "REVISE\nThe second sentence isn't in the facts.",
      ),
      "toolu_2",
      signal,
    );

    expect(output).toMatchObject({ decision: "block" });
    expect((output as { reason: string }).reason).toContain(
      "Run the editor again",
    );
  });

  it("lets APPROVED and a REVISE with numbered edits through", async () => {
    for (const text of [
      "APPROVED",
      "REVISE\n1. Drop the claim about managers: no fact says it.\n2. Say $200, not $250.",
    ]) {
      expect(
        await guardrail(agentReturned("editor", text), "toolu_2", signal),
      ).toEqual({});
    }
  });

  it("doesn't check the writer, whose guardrail is the editor", async () => {
    expect(
      await guardrail(
        agentReturned("writer", "- An unsourced line in a draft."),
        "toolu_2",
        signal,
      ),
    ).toEqual({});
  });
});

describe("researcherOnly", () => {
  it("denies the knowledge tools to the orchestrator, telling it to run the researcher", async () => {
    const output = await researcherOnly(
      pre("mcp__knowledge__cat", { path: "policies/refunds" }),
      "toolu_1",
      signal,
    );

    expect(output).toMatchObject({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.stringContaining("Run the researcher"),
      },
    });
  });

  it("lets the researcher use them, and leaves other tools alone", async () => {
    expect(
      await researcherOnly(
        pre("mcp__knowledge__find", { query: "refund" }, "researcher"),
        "toolu_1",
        signal,
      ),
    ).toEqual({});
    expect(
      await researcherOnly(pre("Agent", { prompt: "…" }), "toolu_1", signal),
    ).toEqual({});
  });
});

describe("the checks", () => {
  it("finds bullet and numbered facts without a bracketed source at the end", () => {
    expect(
      unsourcedFacts(
        "Facts:\n- One. [policy:travel]\n* Two.\n3. Three [policy:x] and more.\n4) Four. [policy:y]",
      ),
    ).toEqual(["* Two.", "3. Three [policy:x] and more."]);
  });

  it("reads REVISE only as the first line's verdict", () => {
    expect(reviseWithoutEdits("REVISE")).toBe(true);
    expect(reviseWithoutEdits("REVISE\n1) Fix the amount.")).toBe(false);
    expect(reviseWithoutEdits("APPROVED")).toBe(false);
  });
});

describe("record", () => {
  it("traces each tool call and handoff with its agent and time", async () => {
    const trace: TraceEntry[] = [];
    const times = ["2026-12-14T12:00:00.000Z", "2026-12-14T12:00:05.000Z"];
    const recorder = record(trace, () => new Date(times[trace.length]!));

    await recorder(
      pre("Agent", { prompt: "…", subagent_type: "researcher" }),
      "toolu_1",
      signal,
    );
    await recorder(
      pre("mcp__knowledge__cat", { path: "policies/refunds" }, "researcher"),
      "toolu_3",
      signal,
    );

    expect(trace).toEqual([
      {
        time: "2026-12-14T12:00:00.000Z",
        event: "PreToolUse",
        agent: "orchestrator",
        tool: "Agent",
        toolUseId: "toolu_1",
        handoff: "researcher",
      },
      {
        time: "2026-12-14T12:00:05.000Z",
        event: "PreToolUse",
        agent: "researcher",
        tool: "mcp__knowledge__cat",
        toolUseId: "toolu_3",
      },
    ]);
  });

  it("records a handoff the model names but that isn't one of the agents as unknown", async () => {
    const trace: TraceEntry[] = [];
    await record(trace)(
      pre("Agent", { prompt: "…", subagent_type: "\u001b[2Jhacker" }),
      "toolu_1",
      signal,
    );

    expect(trace[0]!.handoff).toBe("an unknown agent");
  });

  it("traces the end of a call too", async () => {
    const trace: TraceEntry[] = [];
    await record(trace)(agentReturned("editor", "APPROVED"), "toolu_2", signal);

    expect(trace).toEqual([
      expect.objectContaining({
        event: "PostToolUse",
        agent: "orchestrator",
        tool: "Agent",
        handoff: "editor",
      }),
    ]);
  });
});

describe("the wiring", () => {
  it("runs foreground and guardrail on the Agent tool only, and record on every tool, before and after", () => {
    const hooks = explainerHooks([]);

    expect(hooks.PreToolUse?.map((matcher) => matcher.matcher)).toEqual([
      "Agent",
      "mcp__knowledge__.*",
      undefined,
    ]);
    expect(hooks.PreToolUse?.[0]?.hooks).toEqual([foreground]);
    expect(hooks.PreToolUse?.[1]?.hooks).toEqual([researcherOnly]);
    expect(hooks.PostToolUse?.map((matcher) => matcher.matcher)).toEqual([
      "Agent",
      undefined,
    ]);
    expect(hooks.PostToolUse?.[0]?.hooks).toEqual([guardrail]);
    // The same recorder on both events, so one trace holds the whole run.
    expect(hooks.PreToolUse?.[2]?.hooks[0]).toBe(
      hooks.PostToolUse?.[1]?.hooks[0],
    );
  });

  it("gives the orchestrator only the Agent tool, the three agents and the knowledge server", () => {
    const options = explainerOptions([]);

    expect(options.systemPrompt).toBe(ORCHESTRATOR_PROMPT);
    // A run that keeps getting blocked stops at its turns, dollars or deadline.
    expect(options).toMatchObject({ maxTurns: 24, maxBudgetUsd: 0.5 });
    expect(options.abortController).toBeInstanceOf(AbortController);
    expect(EXPLAINER_LIMITS.timeMs).toBe(300_000);
    // It only passes the work along, so Haiku; writing and judging stay on Sonnet.
    expect(options.model).toBe("haiku");
    expect(options.tools).toEqual(["Agent"]);
    expect(options.agents).toBe(AGENTS);
    expect(Object.keys(options.mcpServers ?? {})).toEqual(["knowledge"]);
    // The SDK's process gets only what it needs, never the other server secrets.
    // No API key either: the SDK runs on the Claude Code sign-in.
    expect(Object.keys(options.env ?? {}).sort()).toEqual([
      "HOME",
      "LOGNAME",
      "PATH",
      "TMPDIR",
      "USER",
    ]);
  });
});

describe("the agents", () => {
  it("runs the researcher on Haiku with the knowledge tools, sourcing every fact in brackets", () => {
    expect(AGENTS.researcher.model).toBe("haiku");
    expect(AGENTS.researcher.tools).toEqual([
      "mcp__knowledge__find",
      "mcp__knowledge__ls",
      "mcp__knowledge__cat",
      "mcp__knowledge__grep",
    ]);
    // find first, then cat, as the prompt says; the code doesn't enforce the order.
    expect(AGENTS.researcher.prompt).toContain(
      "Search the knowledge base with find first, then read the paths that look right with cat",
    );
    expect(AGENTS.researcher.prompt).toContain(
      "End every fact with its source in brackets",
    );
    expect(AGENTS.researcher.disallowedTools).toEqual(
      expect.arrayContaining(["Bash", "Write", "Edit", "WebFetch"]),
    );
  });

  it("runs the writer and the editor on Sonnet with no tools", () => {
    for (const agent of [AGENTS.writer, AGENTS.editor]) {
      expect(agent.model).toBe("sonnet");
      expect(agent.tools).toEqual([]);
      expect(agent.disallowedTools).toEqual(
        expect.arrayContaining(["Bash", "Write", "Edit", "WebFetch", "mcp__*"]),
      );
    }
    expect(AGENTS.editor.prompt).toContain("answer APPROVED alone");
    expect(AGENTS.editor.prompt).toContain("REVISE on the first line");
    expect(AGENTS.editor.prompt).toContain("numbered list");
  });

  it("writes the workflow into the orchestrator's prompt, with at most two revisions and both endings", () => {
    expect(MAX_REVISIONS).toBe(2);
    expect(ORCHESTRATOR_PROMPT).toContain(
      "Go back to the writer at most 2 times",
    );
    expect(ORCHESTRATOR_PROMPT).toContain(
      "APPROVED on the first line, then the reply",
    );
    expect(ORCHESTRATOR_PROMPT).toContain(
      "NOT APPROVED on the first line, then the latest draft, then the editor's remaining edits",
    );
    expect(ORCHESTRATOR_PROMPT).toContain("run that agent again");
  });
});

describe("the knowledge server", () => {
  it(
    "serves find, ls, cat and grep over every section in process, under the name knowledge",
    asAdmin(async () => {
      const server = knowledgeServer();
      expect(server).toMatchObject({ type: "sdk", name: KNOWLEDGE_SERVER });
      expect(KNOWLEDGE_TOOLS).toEqual(
        sdkKnowledgeTools().map((entry) => `mcp__knowledge__${entry.name}`),
      );

      const [find, ls, cat] = sdkKnowledgeTools();
      const found = await find!.handler({ query: "refund" }, undefined);
      expect(found.content[0]).toMatchObject({
        type: "text",
        text: expect.stringContaining("policies/refunds#"),
      });
      // The researcher works for employees: every section is there.
      const sections = await ls!.handler({}, undefined);
      expect((sections.content[0] as { text: string }).text).toContain(
        "people/",
      );
      const missing = await cat!.handler({ path: "policies/nope" }, undefined);
      expect(missing.isError).toBe(true);
      expect(missing.content[0]).toMatchObject({
        text: expect.stringContaining(
          'There is no document at "policies/nope"',
        ),
      });
    }),
  );
});
