/**
 * A real long chat, run only by `pnpm test:live` (only the compaction checks: `pnpm
 * test:live -t compaction`). The person names a project codename, then WorkBot reads 3
 * long pages, which pushes the history past its 24,000-token budget; the last question
 * asks for the codename. The middle is summarized on the small model and the reply,
 * on the small model too (CHAT_MODEL), must still give it. It needs ANTHROPIC_API_KEY
 * in `.env.local` and spends the key owner's credit, about $0.0025 (2 Haiku calls).
 * Skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { CONTEXT_BUDGET, sizeOf } from "@/lib/context";
import { ANTHROPIC_MODELS } from "@/lib/providers";

import { POST } from "./route";

const viaCli = process.env.LIVE_PROVIDER === "claude";

// after() and cookies() need a Next.js request; no visitor cookie, so no memory calls.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

/** A long page about office logistics, about 10,000 tokens. */
const page = (topic: string) =>
  Array.from(
    { length: 400 },
    (_, i) =>
      `${topic} note ${i}: desks, chairs, badges and meeting rooms are booked through the facilities portal.`,
  ).join(" ");

describe.skipIf(viaCli)("compaction: a chat past the budget", () => {
  it("still answers, and remembers what was said at the start", async () => {
    vi.stubEnv("CHAT_MODEL", process.env.CHAT_MODEL ?? ANTHROPIC_MODELS[0].id);
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("CHAT_API_SECRET", "live-test-secret");

    const messages = [
      {
        id: "u0",
        role: "user",
        parts: [
          {
            type: "text",
            text: "My project's codename is BLUEFIN. I'll ask you to read a few pages next.",
          },
        ],
      },
      ...["Lisbon office", "Porto office", "Madrid office"].flatMap(
        (topic, i) => [
          {
            id: `u${i + 1}`,
            role: "user",
            parts: [
              {
                type: "text",
                text: `Read https://intranet.example/${i} about the ${topic}.`,
              },
            ],
          },
          {
            id: `a${i + 1}`,
            role: "assistant",
            parts: [
              {
                type: "tool-read_url",
                toolCallId: `call-${i}`,
                state: "output-available",
                input: { url: `https://intranet.example/${i}` },
                output: page(topic),
              },
              { type: "text", text: `I read the ${topic} page.` },
            ],
          },
        ],
      ),
      {
        id: "u9",
        role: "user",
        parts: [
          {
            type: "text",
            text: "What codename did I give my project at the start? One short sentence, no tools.",
          },
        ],
      },
    ];
    const total = messages.reduce(
      (sum, message) => sum + sizeOf(message as never),
      0,
    );
    expect(total).toBeGreaterThan(CONTEXT_BUDGET);

    const response = await POST(
      new Request("http://localhost/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer live-test-secret",
        },
        body: JSON.stringify({ id: "live-long-chat", messages }),
      }),
    );
    expect(response.status).toBe(200);

    const events = (await response.text())
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice("data: ".length)));
    const errors = events.filter((event) => event.type === "error");
    const answer = events
      .filter((event) => event.type === "text-delta")
      .map((event) => event.delta)
      .join("");
    console.info(
      `long chat: ~${total} tokens sent in; errors ${JSON.stringify(errors)}; answer: ${answer}`,
    );

    expect(errors).toEqual([]);
    expect(answer.toUpperCase()).toContain("BLUEFIN");
  });
});
