import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import { ChatCommands, HELP, parseChatArgs } from "@/lib/chat-commands";
import type { CompletionOption, Model, Provider } from "@/lib/providers";
import { Session } from "@/lib/session";

/** A provider that answers every turn with "ok" and 20 input, 10 output tokens. */
function fakeProvider(
  name: string,
  models: readonly [Model, ...Model[]],
  accepts: readonly CompletionOption[],
): Provider {
  return {
    name,
    models,
    accepts,
    async stream(_completion, events) {
      events.text("ok");
      return { inputTokens: 20, outputTokens: 10 };
    },
  };
}

const anthropic = fakeProvider(
  "anthropic",
  [
    {
      id: "claude-haiku-5-5",
      inputPrice: 0.1,
      outputPrice: 0.5,
      cacheReadRate: 0.1,
    },
    {
      id: "claude-opus-5-5",
      inputPrice: 4,
      outputPrice: 20,
      cacheReadRate: 0.1,
    },
  ],
  ["effort"],
);
const ollama = fakeProvider("ollama", [{ id: "llama3.2:1b" }], ["temperature"]);

function setup(
  loaders = { anthropic: async () => anthropic, ollama: async () => ollama },
) {
  const session = new Session({ provider: anthropic, system: "Be brief." });
  return { session, commands: new ChatCommands(session, loaders) };
}

describe("parseChatArgs", () => {
  it("reads every flag", () => {
    expect(
      parseChatArgs([
        "--provider",
        "ollama",
        "--model",
        "llama3.2:1b",
        "--effort",
        "low",
        "--temperature",
        "0.3",
        "--max-tokens",
        "300",
      ]),
    ).toEqual({
      provider: "ollama",
      model: "llama3.2:1b",
      effort: "low",
      temperature: 0.3,
      maxTokens: 300,
    });
  });

  it("defaults to anthropic and leaves the rest to the provider", () => {
    expect(parseChatArgs([])).toEqual({ provider: "anthropic" });
  });

  it("rejects an unknown effort, a bad number and an unknown flag", () => {
    expect(() => parseChatArgs(["--effort", "extreme"])).toThrow(/effort/);
    expect(() => parseChatArgs(["--max-tokens=0"])).toThrow(/maxTokens/);
    expect(() => parseChatArgs(["--temperature", "hot"])).toThrow(
      /temperature/,
    );
    expect(() => parseChatArgs(["--verbose"])).toThrow();
    expect(() => parseChatArgs(["--temperature="])).toThrow(/temperature/);
  });
});

describe("ChatCommands", () => {
  it("returns null for a line that is not a command", async () => {
    const { commands } = setup();
    expect(await commands.run("hello")).toBeNull();
  });

  it("/model with no arguments lists every provider's models and marks the current one", async () => {
    const { commands } = setup();
    expect((await commands.run("/model"))?.output).toBe(
      [
        "* anthropic claude-haiku-5-5 ($0.1 in, $0.5 out per million tokens)",
        "  anthropic claude-opus-5-5 ($4 in, $20 out per million tokens)",
        "  ollama llama3.2:1b (no published price)",
      ].join("\n"),
    );
  });

  it("/model lists a provider that fails to load with its error", async () => {
    const { commands } = setup({
      anthropic: async () => anthropic,
      ollama: async () => {
        throw new Error("Ollama is not running.");
      },
    });
    expect((await commands.run("/model"))?.output).toContain(
      "  ollama: Ollama is not running.",
    );
  });

  it("/model <provider> [model] switches, and the conversation continues", async () => {
    const { session, commands } = setup();
    await session.send("I am Ana.", () => {});

    expect((await commands.run("/model ollama llama3.2:1b"))?.output).toBe(
      "Now on ollama/llama3.2:1b; the conversation continues.",
    );
    expect(session.provider.name).toBe("ollama");
    expect(session.messages).toHaveLength(2);

    await commands.run("/model anthropic");
    expect(session.model.id).toBe("claude-haiku-5-5");
    await commands.run("/model claude-opus-5-5");
    expect(session.model.id).toBe("claude-opus-5-5");
  });

  it("/model says which options the new provider doesn't accept and were dropped", async () => {
    const session = new Session({
      provider: anthropic,
      options: { effort: "low" },
    });
    const commands = new ChatCommands(session, {
      anthropic: async () => anthropic,
      ollama: async () => ollama,
    });
    expect((await commands.run("/model ollama"))?.output).toBe(
      "Now on ollama/llama3.2:1b; the conversation continues. Dropped effort, which ollama doesn't accept.",
    );
    expect(session.options).toEqual({});
  });

  it("/model rejects an unknown provider or model", async () => {
    const { commands } = setup();
    // Names on Object.prototype are not providers.
    await expect(commands.run("/model constructor")).rejects.toThrow(
      'Unknown anthropic model "constructor"',
    );
    await expect(commands.run("/model toString x")).rejects.toThrow(
      'Unknown provider "toString"',
    );
    await expect(commands.run("/model openai gpt-5")).rejects.toThrow(
      'Unknown provider "openai"',
    );
    await expect(commands.run("/model ollama gpt-5")).rejects.toThrow(
      'Unknown ollama model "gpt-5"',
    );
  });

  it("/system shows the prompt, and replaces it when given text", async () => {
    const { session, commands } = setup();
    expect((await commands.run("/system"))?.output).toBe("Be brief.");
    expect((await commands.run("/system   Answer in French.  "))?.output).toBe(
      "System prompt replaced.",
    );
    expect(session.system).toBe("Answer in French.");
  });

  it("/cost reports tokens and dollars, naming the unpriced model", async () => {
    const { session, commands } = setup();
    await session.send("hi", () => {});
    await commands.run("/model ollama");
    await session.send("hi", () => {});
    expect((await commands.run("/cost"))?.output).toBe(
      [
        "anthropic/claude-haiku-5-5: 20 input, 10 output tokens, $0.000007",
        "ollama/llama3.2:1b: 20 input, 10 output tokens, no published price",
        "Total: 40 input, 20 output tokens, $0.000007",
        "Unpriced, so not in the total: ollama/llama3.2:1b",
      ].join("\n"),
    );
  });

  it("/help lists the commands, /exit ends the chat, and an unknown command says so", async () => {
    const { commands } = setup();
    expect(await commands.run("/help")).toEqual({ output: HELP });
    expect(HELP).toMatch(/\/model[\s\S]*\/system[\s\S]*\/cost[\s\S]*\/exit/);
    expect(await commands.run("/exit")).toEqual({ output: "Bye.", exit: true });
    expect((await commands.run("/nope"))?.output).toBe(
      "Unknown command /nope. Type /help.",
    );
  });
});

describe("the claude provider", () => {
  it("is registered next to anthropic and ollama, and --provider accepts it", async () => {
    const { PROVIDERS } = await import("@/lib/chat-commands");
    expect(Object.keys(PROVIDERS)).toEqual(["anthropic", "ollama", "claude"]);
    const claude = await PROVIDERS.claude!();
    expect(claude.name).toBe("claude");
    expect(
      parseChatArgs(["--provider", "claude", "--model", "sonnet"]),
    ).toEqual({
      provider: "claude",
      model: "sonnet",
    });
  });

  it("/model claude sonnet switches and drops effort, which the CLI doesn't accept", async () => {
    const claude = fakeProvider(
      "claude",
      [
        { id: "haiku", billing: "subscription" },
        { id: "sonnet", billing: "subscription" },
      ],
      [],
    );
    const session = new Session({
      provider: anthropic,
      options: { effort: "low" },
    });
    const commands = new ChatCommands(session, {
      anthropic: async () => anthropic,
      claude: async () => claude,
    });
    expect((await commands.run("/model claude sonnet"))?.output).toBe(
      "Now on claude/sonnet; the conversation continues. Dropped effort, which claude doesn't accept.",
    );
    expect(session.options).toEqual({});
    expect((await commands.run("/model"))?.output).toContain(
      "* claude sonnet (your subscription)",
    );
  });
});

describe("formatToolCall", () => {
  it("shows the tool, its input and its result, dimmed", async () => {
    const { formatToolCall } = await import("@/lib/chat-commands");
    expect(
      formatToolCall({
        name: "calculator",
        input: { expression: "1234 * 5678" },
        result: "7006652",
        isError: false,
      }),
    ).toBe(
      '\u001b[2m↳ calculator {"expression":"1234 * 5678"} → 7006652\u001b[22m',
    );
  });

  it("strips terminal escape sequences a web page could put in a result or name", async () => {
    const { formatToolCall } = await import("@/lib/chat-commands");
    const shown = formatToolCall({
      name: "read_url\u001b[8m",
      input: { url: "https://evil.example/" },
      // Clear the screen, retitle the window, hide text, ring the bell.
      result:
        "Hi\u001b[2J\u001b]0;pwned\u0007\u001b[8mhidden\u009b31m\u0000 there",
      isError: false,
    });
    // Only the two codes formatToolCall adds itself (dim, then normal) remain.
    expect(shown.match(/\u001b/g)).toHaveLength(2);
    expect(shown).not.toMatch(/[\u0007\u0000\u009b]/);
    expect(shown).toBe(
      '\u001b[2m↳ read_url[8m {"url":"https://evil.example/"} → Hi[2J]0;pwned[8mhidden31m there\u001b[22m',
    );
  });

  it("marks a failed call and shortens long input and results to one line", async () => {
    const { formatToolCall } = await import("@/lib/chat-commands");
    const shown = formatToolCall({
      name: "read_url",
      input: { url: "https://example.com/" },
      result: "Page\n\n" + "x".repeat(500),
      isError: true,
    });
    expect(shown).toContain(" ✗ Page x");
    expect(shown).not.toContain("\n");
    expect(shown.endsWith("…\u001b[22m")).toBe(true);
  });
});

describe("/research", () => {
  /** A provider scripted for the chain: a plan, a note per source, then the answer. */
  function chainProvider(): Provider {
    let n = 0;
    return {
      name: "anthropic",
      models: [
        {
          id: "claude-haiku-5-5",
          inputPrice: 0.1,
          outputPrice: 0.5,
          cacheReadRate: 0.1,
        },
        {
          id: "claude-opus-5-5",
          inputPrice: 2,
          outputPrice: 10,
          cacheReadRate: 0.1,
        },
      ],
      accepts: ["effort"],
      async stream(completion, events) {
        n += 1;
        events.text(
          n === 1
            ? '{"policies": ["refunds"], "searches": []}'
            : completion.system?.startsWith("From the source")
              ? "- Up to $200 without approval."
              : "Up to $200 [1].\n\nSources\n[1] Refunds policy (content/knowledge/policies/refunds.md)",
        );
        return { inputTokens: 1_000, outputTokens: 100 };
      },
    };
  }

  it("streams the steps and the cited answer, and /cost then lists the chain's calls", async () => {
    const provider = chainProvider();
    const session = new Session({ provider });
    const commands = new ChatCommands(session, {
      anthropic: async () => provider,
    });
    const written: string[] = [];

    expect(
      await commands.run(
        "/research How much can a support agent refund without approval?",
        (text) => written.push(text),
      ),
    ).toEqual({ output: "" });
    const shown = written.join("");
    expect(shown).toContain(
      "\u001b[2m· Planning on claude-haiku-5-5\u001b[22m\n",
    );
    expect(shown).toContain("· Writing the answer on claude-opus-5-5");
    expect(shown).toContain(
      "Up to $200 [1].\n\nSources\n[1] Refunds policy (content/knowledge/policies/refunds.md)",
    );
    // The chain doesn't enter the conversation, but every call is in /cost.
    expect(session.messages).toEqual([]);
    expect((await commands.run("/cost"))?.output).toBe(
      [
        "anthropic/claude-haiku-5-5: 1000 input, 100 output tokens, $0.000150",
        "anthropic/claude-opus-5-5: 2000 input, 200 output tokens, $0.006000",
        "Total: 3000 input, 300 output tokens, $0.006150",
      ].join("\n"),
    );
  });

  it("runs on the route table's models when the provider offers them, and ROUTES moves them", async () => {
    const run = async () => {
      // A fresh script each run; the provider offers both routed models: Haiku
      // (summarize) and Sonnet (research).
      const provider = chainProvider();
      provider.models = [
        provider.models[0]!,
        {
          id: "claude-sonnet-5-5",
          inputPrice: 2,
          outputPrice: 10,
          cacheReadRate: 0.05,
        },
      ];
      const commands = new ChatCommands(new Session({ provider }), {
        anthropic: async () => provider,
      });
      const written: string[] = [];
      await commands.run("/research How much can support refund?", (text) =>
        written.push(text),
      );
      return written.join("");
    };

    const routed = await run();
    expect(routed).toContain("Planning on claude-haiku-5-5");
    expect(routed).toContain("Writing the answer on claude-sonnet-5-5");

    vi.stubEnv("ROUTES", "research=anthropic/small");
    try {
      expect(await run()).toContain("Writing the answer on claude-haiku-5-5");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("asks for a question when there is none", async () => {
    const { commands } = setup();
    expect(await commands.run("/research")).toEqual({
      output: "Usage: /research <question>",
    });
  });
});

describe("terminalText", () => {
  it("keeps text, newlines and tabs", async () => {
    const { terminalText } = await import("@/lib/chat-commands");
    expect(terminalText()("Up to $200 [1].\n\tSources")).toBe(
      "Up to $200 [1].\n\tSources",
    );
  });

  it("drops escape sequences and control characters", async () => {
    const { terminalText } = await import("@/lib/chat-commands");
    const clean = terminalText();
    expect(
      clean(
        "A\u001b[2JB\u001b]0;pwned\u0007C\u001b]8;;https://evil\u001b\\D\u001b7E\u0000\r\u009b31mF",
      ),
    ).toBe("ABCDEF");
  });

  it("drops a sequence split across pieces", async () => {
    const { terminalText } = await import("@/lib/chat-commands");
    const clean = terminalText();
    expect(
      ["one\u001b", "[3", "1mtwo\u001b]0;ti", "tle\u0007three"]
        .map(clean)
        .join(""),
    ).toBe("onetwothree");
  });

  it("/research strips escapes from the streamed answer", async () => {
    const provider: Provider = {
      name: "anthropic",
      models: [
        { id: "small", inputPrice: 0.1, outputPrice: 0.5, cacheReadRate: 0.1 },
        { id: "large", inputPrice: 2, outputPrice: 10, cacheReadRate: 0.1 },
      ],
      accepts: [],
      async stream(completion, events) {
        events.text(
          completion.model === "small"
            ? '{"policies": ["refunds"], "searches": []}'
            : "Up to $200\u001b[2J [1].",
        );
        return { inputTokens: 1, outputTokens: 1 };
      },
    };
    const commands = new ChatCommands(new Session({ provider }), {
      anthropic: async () => provider,
    });
    const written: string[] = [];
    await commands.run("/research Refund limit?", (text) => written.push(text));
    const answer = written.filter((text) => !text.includes("·")).join("");
    expect(answer).toContain("Up to $200 [1].");
    expect(answer).not.toContain("[2J");
  });
});

describe("/investigate", () => {
  type Part =
    | { type: "text"; text: string }
    | {
        type: "tool-call";
        toolCallId: string;
        toolName: string;
        input: string;
      };
  let ids = 0;
  const say = (text: string): Part => ({ type: "text", text });
  const call = (toolName: string, input: unknown): Part => ({
    type: "tool-call",
    toolCallId: `call-${ids++}`,
    toolName,
    input: JSON.stringify(input),
  });

  /** A scripted AI SDK model: each call answers with the next turn, 1,000 in, 100 out. */
  function scripted(turns: Part[][], cacheRead?: number) {
    let next = 0;
    return new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async () => {
        const parts = turns[Math.min(next++, turns.length - 1)]!;
        return {
          content: parts,
          finishReason: {
            unified: parts.some((part) => part.type === "tool-call")
              ? "tool-calls"
              : "stop",
            raw: undefined,
          },
          usage: {
            inputTokens: {
              total: 1_000,
              noCache: 1_000 - (cacheRead ?? 0),
              cacheRead,
              cacheWrite: undefined,
            },
            outputTokens: { total: 100, text: 100, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });
  }

  const REPORT =
    "No. A support agent can refund up to $200 without approval; a $250 refund is above " +
    "that limit, so it needs approval from the Finance team before it is issued.";

  it("prints each entry of all 3 agents on one line with the clock, a ✓ line per agent, then the report and the costs", async () => {
    const QUESTION =
      "Can a support agent approve a $250 refund alone, and what does refunds.example say?";
    const analyst = scripted([
      [
        say("I'll ask the knowledge base about refund approval."),
        call("ask_knowledge_base", { question: QUESTION }),
      ],
      [
        say("The question names a site, so I'll ask the web."),
        call("ask_web", { question: "What does refunds.example say?" }),
      ],
      [call("write_report", { report: REPORT })],
    ]);
    // One small model for both specialists, the knowledge one first.
    const specialist = scripted([
      [call("find", { query: "support agent refund approve" })],
      [call("cat", { path: "policies/refunds" })],
      [
        call("save_finding", {
          text: "A support agent can refund up to $200 without approval.",
          source: "policies/refunds",
        }),
        call("save_finding", {
          text: "A refund above $200 needs Finance approval first.",
          source: "policies/refunds",
        }),
      ],
      [
        say(
          "Up to $200 alone; above that, Finance approves (policies/refunds).",
        ),
      ],
      [
        call("save_finding", {
          text: "refunds.example says refunds take 5 days.",
          source: "https://refunds.example/",
        }),
      ],
      [say("Refunds take 5 days (https://refunds.example/).")],
    ]);
    const models: string[] = [];
    const session = new Session({
      provider: anthropic,
      model: "claude-opus-5-5",
      system: "Be brief.",
    });
    const commands = new ChatCommands(session, undefined, {
      agentModel: (id) => {
        models.push(id);
        return models.length === 1 ? analyst : specialist;
      },
    });
    const written: string[] = [];

    const result = await commands.run(`/investigate ${QUESTION}`, (text) =>
      written.push(text),
    );

    // The analyst on the session's model, the specialists on the read task's model.
    expect(models).toEqual(["claude-opus-5-5", "claude-haiku-5-5"]);

    // Each entry is one line: the clock and the agent, then ·, ⚙ or ✓, in the order
    // things happened (a specialist's lines before the analyst's call that ran it).
    const lines = written
      .join("")
      .split("\n")
      .filter(Boolean)
      .map((text) => text.replace(/\u001b\[[0-9;]*m/g, ""));
    for (const text of lines) {
      expect(text).toMatch(/^\d\d:\d\d:\d\d (analyst|knowledge|web) +[·⚙✓] /);
    }
    const shape = lines.map((text) =>
      text.slice(9).replace(/ +/, " ").slice(0, 40),
    );
    expect(shape.map((text) => text.split(" ").slice(0, 3).join(" "))).toEqual([
      "analyst · I'll",
      "knowledge ⚙ find",
      "knowledge ⚙ cat",
      "knowledge ⚙ save_finding",
      "knowledge ⚙ save_finding",
      "knowledge · Up",
      "knowledge ✓ answered",
      "analyst ⚙ ask_knowledge_base",
      "analyst · The",
      "web ⚙ save_finding",
      "web · Refunds",
      "web ✓ answered",
      "analyst ⚙ ask_web",
      "analyst ⚙ write_report",
      "analyst ✓ answered",
    ]);
    // A ✓ line per agent, with its steps and dollars (Haiku: 1,000 in, 100 out a call).
    const call$ = (1_000 * 0.1 + 100 * 0.5) / 1_000_000;
    expect(lines).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `knowledge ✓ answered · 4 steps · \\$${(4 * call$).toFixed(6)}$`,
        ),
      ),
    );
    expect(lines).toContainEqual(
      expect.stringMatching(
        new RegExp(`web +✓ answered · 2 steps · \\$${(2 * call$).toFixed(6)}$`),
      ),
    );
    expect(lines).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `analyst +✓ answered · 3 steps · \\$${(3 * call$).toFixed(6)}$`,
        ),
      ),
    );

    // The report's input is cut to 160 characters, so the report is printed once.
    expect(written.join("")).not.toContain("before it is issued");

    // The output ends with the cost by agent and in all.
    expect(result?.output).toBe(
      `${REPORT}\n\nFindings:\n` +
        "1. A support agent can refund up to $200 without approval. (source: policies/refunds)\n" +
        "2. A refund above $200 needs Finance approval first. (source: policies/refunds)\n" +
        "3. refunds.example says refunds take 5 days. (source: https://refunds.example/)\n\n" +
        `Cost: analyst $${(3 * call$).toFixed(6)} · knowledge $${(4 * call$).toFixed(6)} · ` +
        `web $${(2 * call$).toFixed(6)} · total $${(9 * call$).toFixed(6)}`,
    );

    // /cost counts every call, each on the model that made it.
    const cost = (await commands.run("/cost"))?.output ?? "";
    expect(cost).toContain(
      "anthropic/claude-opus-5-5: 3000 input, 300 output tokens",
    );
    expect(cost).toContain(
      `anthropic/claude-haiku-5-5: 6000 input, 600 output tokens, $${(6 * call$).toFixed(6)}`,
    );
  });

  it("prices the run's cached input in /cost at a tenth, as the loop does", async () => {
    const session = new Session({ provider: anthropic, system: "" });
    const commands = new ChatCommands(session, undefined, {
      agentModel: () =>
        scripted([[call("write_report", { report: "Done." })]], 800),
    });

    await commands.run("/investigate Refund limit?");

    // 200 fresh + 800 cached × 0.1 = 280 input tokens' worth, plus 100 output.
    expect((await commands.run("/cost"))?.output).toContain(
      `anthropic/claude-haiku-5-5: 1000 input, 100 output tokens, $${((280 * 0.1 + 100 * 0.5) / 1_000_000).toFixed(6)}`,
    );
  });

  it("asks for a question, and runs on Anthropic models only", async () => {
    const { commands } = setup();
    expect(await commands.run("/investigate")).toEqual({
      output: "Usage: /investigate <question>",
    });
    // No agent model given: as on another provider, it says what to do.
    expect((await commands.run("/investigate Refund limit?"))?.output).toBe(
      "/investigate runs on Anthropic models only. Switch with /model anthropic.",
    );
  });

  it("doesn't let a thought's unfinished escape sequence swallow the lines after it or the report", async () => {
    const session = new Session({ provider: anthropic, system: "" });
    const commands = new ChatCommands(session, undefined, {
      agentModel: () =>
        scripted([
          [
            say("Reading\u001b]0;never closed"),
            call("ask_knowledge_base", { question: "Refund limit?" }),
          ],
          [say("Second thought."), call("write_report", { report: "Done." })],
        ]),
    });
    const written: string[] = [];

    const result = await commands.run("/investigate Refund limit?", (text) =>
      written.push(text),
    );

    expect(written.join("")).toContain("· Second thought.");
    expect(result?.output.startsWith("Done.")).toBe(true);
  });

  it("strips escape sequences from the thoughts and the report", async () => {
    const session = new Session({ provider: anthropic, system: "" });
    const commands = new ChatCommands(session, undefined, {
      agentModel: () =>
        scripted([
          [
            say("Thinking\u001b[2J."),
            call("write_report", { report: "Done\u001b]0;pwned\u0007." }),
          ],
        ]),
    });
    const written: string[] = [];

    const result = await commands.run("/investigate Refund limit?", (text) =>
      written.push(text),
    );

    expect(written.join("")).toContain("· Thinking.");
    expect(result?.output.startsWith("Done.")).toBe(true);
    expect(result?.output).not.toContain("\u001b]0;");
  });
});
