import { MockLanguageModelV4 } from "ai/test";

/**
 * A scripted model for questions on a sheet: each call answers with the next turn, the
 * last repeating, and `prompts` keeps what every call was sent.
 */

/** The messages one model call was sent. */
export type Prompt = readonly { role: string; content: unknown }[];

export type Part =
  | { type: "text"; text: string }
  | { type: "tool-call"; toolCallId: string; toolName: string; input: string };

let ids = 0;

/** A call of the query tool with `input` (an object with `sql`, or any other shape). */
export const query = (input: string | object): Part => ({
  type: "tool-call",
  toolCallId: `call-${ids++}`,
  toolName: "query",
  input: JSON.stringify(typeof input === "string" ? { sql: input } : input),
});

export const say = (text: string): Part => ({ type: "text", text });

export function scripted(script: Part[][]) {
  let next = 0;
  const prompts: Prompt[] = [];
  const model = new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async ({ prompt }) => {
      prompts.push(prompt);
      const parts = script[Math.min(next++, script.length - 1)]!;
      const calls = parts.some((part) => part.type === "tool-call");
      return {
        content: parts,
        finishReason: {
          unified: calls ? "tool-calls" : "stop",
          raw: undefined,
        },
        usage: {
          inputTokens: {
            total: 100,
            noCache: 100,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 20, text: 20, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  return { model, prompts };
}

/** The system prompt the model was sent first. */
export function systemOf(prompts: Prompt[]): string {
  const system = prompts[0]?.find((message) => message.role === "system");
  return typeof system?.content === "string" ? system.content : "";
}
