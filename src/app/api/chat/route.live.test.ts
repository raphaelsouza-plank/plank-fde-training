/**
 * A real call, run only by `pnpm test:live` (only this one: `pnpm test:live -t "web chat"`).
 * It posts one question to POST /api/chat on Anthropic's small model, Claude Haiku 5.5
 * (CHAT_MODEL, set here unless `.env.local` sets it), and reads the UI message stream:
 * the model must call the calculator. It needs ANTHROPIC_API_KEY in `.env.local` and
 * spends the key owner's credit, about $0.0003. The Claude CLI has no AI SDK adapter, so
 * it is skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { ANTHROPIC_MODELS } from "@/lib/providers";

import { POST } from "./route";

// Tests may read the environment; app code goes through src/lib/config.ts.
const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("web chat", () => {
  it("streams the calculator call for 1234 * 5678 from the small model", async () => {
    vi.stubEnv("CHAT_MODEL", process.env.CHAT_MODEL ?? ANTHROPIC_MODELS[0].id);
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("CHAT_API_SECRET", "live-test-secret");

    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer live-test-secret",
        },
        body: JSON.stringify({
          id: "live-chat",
          messages: [
            {
              id: "m1",
              role: "user",
              parts: [{ type: "text", text: "What is 1234 * 5678?" }],
            },
          ],
        }),
      }),
    );
    expect(response.status).toBe(200);

    const events = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice("data: ".length)));
    const answer = events
      .filter((event) => event.type === "text-delta")
      .map((event) => event.delta)
      .join("");
    const input = events.find(
      (event) =>
        event.type === "tool-input-available" &&
        event.toolName === "calculator",
    );
    const output = events.find(
      (event) => event.type === "tool-output-available",
    );
    console.info(
      `${process.env.CHAT_MODEL}: ${events.length} events\n` +
        `tool-input-available calculator ${JSON.stringify(input?.input)}\n` +
        `tool-output-available ${JSON.stringify(output?.output)}\n` +
        `answer: ${answer}`,
    );

    expect(input).toBeDefined();
    expect(output?.output).toBe("7006652");
    expect(answer.replace(/[,\s]/g, "")).toContain("7006652");
  });
});
