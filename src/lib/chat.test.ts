import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { chatTools, systemMessages, unknownTools } from "@/lib/chat";
import { calculator, createTools } from "@/lib/tools";

const registry = createTools({ braveSearchApiKey: null, noteOwner: "web" });

// The SDK's options type is internal; execute only reads the call id.
const callOptions = { toolCallId: "call-1", messages: [] } as never;

beforeEach(() => {
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("chatTools", () => {
  it("has every registered tool, with the registry's description", () => {
    const tools = chatTools(registry);
    expect(Object.keys(tools)).toEqual(registry.map((tool) => tool.name));
    expect(Object.keys(tools)).toEqual(["calculator", "read_url", "save_note"]);
    expect(tools.calculator!.description).toBe(calculator.description);
  });

  it("uses the registry's own schema", () => {
    expect(chatTools(registry).calculator!.inputSchema).toBe(calculator.input);
  });

  it("runs the registry's tool: the calculator returns its result", async () => {
    const result = await chatTools(registry).calculator!.execute!(
      { expression: "1234 * 5678" },
      callOptions,
    );
    expect(result).toBe("7006652");
  });

  it("throws a failed call's message, so the stream shows a tool error", async () => {
    await expect(
      chatTools(registry).calculator!.execute!(
        { expression: "2 +" },
        callOptions,
      ),
    ).rejects.toThrow(/^calculator failed:/);
  });

  it("gives the web chat the customer tools: the knowledge tools, the calculator and read_url, no notes", () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", undefined);
    expect(Object.keys(chatTools())).toEqual([
      "find",
      "ls",
      "cat",
      "grep",
      "calculator",
      "read_url",
    ]);
  });

  it("leaves web_search out of the web chat, even with a Brave key", () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "BSA-test");
    expect(Object.keys(chatTools())).not.toContain("web_search");
    expect(Object.keys(chatTools())).not.toContain("save_note");
  });
});

describe("unknownTools", () => {
  it("names the tools that message parts use but the tool set lacks", () => {
    const tools = chatTools(
      registry.filter((tool) => tool.name !== "save_note"),
    );
    const messages = [
      {
        id: "m1",
        role: "assistant" as const,
        parts: [
          { type: "text" as const, text: "Done." },
          {
            type: "tool-calculator" as const,
            toolCallId: "1",
            state: "output-available" as const,
            input: { expression: "1+1" },
            output: "2",
          },
          {
            type: "tool-save_note" as const,
            toolCallId: "2",
            state: "output-available" as const,
            input: {},
            output: "",
          },
          {
            type: "dynamic-tool" as const,
            toolName: "delete_everything",
            toolCallId: "3",
            state: "output-available" as const,
            input: {},
            output: "",
          },
        ],
      },
    ];
    expect(unknownTools(messages as never, tools)).toEqual([
      "save_note",
      "delete_everything",
    ]);
  });

  it("names inherited property names as unknown tools", () => {
    const tools = chatTools(registry);
    const messages = [
      {
        id: "m1",
        role: "assistant" as const,
        parts: ["toString", "constructor"].map((name, index) => ({
          type: `tool-${name}`,
          toolCallId: String(index),
          state: "output-available" as const,
          input: {},
          output: "",
        })),
      },
    ];
    expect(unknownTools(messages as never, tools)).toEqual([
      "toString",
      "constructor",
    ]);
  });
});

describe("systemMessages", () => {
  const prompt = {
    role: "system",
    content: "You are WorkBot.",
    providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
  };

  it.each([
    ["no note and no summary", undefined, null],
    ["an empty note and an empty summary", "", ""],
  ])(
    "sends the prompt alone with %s, never an empty block",
    (_, note, summary) => {
      expect(systemMessages("You are WorkBot.", note, summary)).toEqual([
        prompt,
      ]);
    },
  );

  it("sends the note and the summary together as a second, uncached message", () => {
    const [first, second, ...rest] = systemMessages(
      "You are WorkBot.",
      "- The person works on the design team.",
      "The person asked about refunds.",
    );
    expect(first).toEqual(prompt);
    expect(second).toEqual({
      role: "system",
      content: expect.stringContaining(
        "- The person works on the design team.",
      ),
    });
    expect(second!.content).toContain("The person asked about refunds.");
    expect(rest).toEqual([]);
  });

  it("sends a summary alone when there is no note", () => {
    const messages = systemMessages(
      "You are WorkBot.",
      "",
      "Earlier, a refund.",
    );
    expect(messages).toHaveLength(2);
    expect(messages[1]!.content).toContain("Earlier, a refund.");
  });
});
