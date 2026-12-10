/**
 * A real two-turn chat, run only by `pnpm test:live` (only the memory checks: `pnpm
 * test:live -t memory`). The first message tells the small model a fact; once the reply
 * has gone out, the fact is kept; the second message, in the same chat, sends the first
 * reply back as the browser does, its signed thinking included. Before the chat's note
 * was frozen, the changed system prompt voided that thinking and the second turn failed
 * with a 400. It needs ANTHROPIC_API_KEY in `.env.local` and spends the key owner's
 * credit, about $0.0004 (3 Haiku calls). Skipped with LIVE_PROVIDER=claude.
 */
import { readUIMessageStream, type UIMessage, type UIMessageChunk } from "ai";
import { afterEach, describe, expect, it, vi } from "vitest";

import { listMemories } from "@/lib/memory";
import { ANTHROPIC_MODELS } from "@/lib/providers";

import { POST } from "./route";

const viaCli = process.env.LIVE_PROVIDER === "claude";
const VISITOR = "2d8d6dab-5e3b-4f4c-9a7b-9c0d1e2f3a4b";

// after() and cookies() need a Next.js request: run after()'s work by hand, and give
// the request a visitor id.
const pending = vi.hoisted(() => ({
  callbacks: [] as (() => Promise<void>)[],
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (callback: () => Promise<void>) => pending.callbacks.push(callback),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "workbot_visitor" ? { name, value: VISITOR } : undefined,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Posts the chat's messages, as useChat does. */
function send(messages: unknown[]) {
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer live-test-secret",
      },
      body: JSON.stringify({ id: "live-stable-note", messages }),
    }),
  );
}

/** The stream's chunks, and the assistant message they build, as the browser keeps it. */
async function read(response: Response) {
  const chunks = (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice("data: ".length)) as UIMessageChunk);
  let message: UIMessage | undefined;
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  for await (const built of readUIMessageStream({ stream })) message = built;
  return { chunks, message: message! };
}

const said = (id: string, text: string) => ({
  id,
  role: "user",
  parts: [{ type: "text", text }],
});

describe.skipIf(viaCli)("memory: a chat that learns a fact", () => {
  it("answers the next message in the same chat", async () => {
    vi.stubEnv("CHAT_MODEL", process.env.CHAT_MODEL ?? ANTHROPIC_MODELS[0].id);
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("CHAT_API_SECRET", "live-test-secret");

    const question = said(
      "m1",
      "I'm on the design team. Think it over, then reply with one short sentence.",
    );
    const first = await send([question]);
    expect(first.status).toBe(200);
    const { message: reply } = await read(first);
    for (const callback of pending.callbacks.splice(0)) await callback();

    const thinking = reply.parts.filter((part) => part.type === "reasoning");
    const memories = await listMemories(VISITOR);

    const second = await send([
      question,
      reply,
      said("m2", "What team am I on? One short sentence."),
    ]);
    expect(second.status).toBe(200);
    const { chunks, message: answer } = await read(second);
    const errors = chunks.filter((chunk) => chunk.type === "error");
    const text = answer.parts
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
    console.info(
      `stable note: first reply had ${thinking.length} thinking part(s); ` +
        `kept ${JSON.stringify(memories.map((m) => m.text))}; ` +
        `second turn errors ${JSON.stringify(errors)}; answer: ${text}`,
    );

    // The case that failed: a fact kept between the turns, and thinking sent back.
    expect(memories.length).toBeGreaterThan(0);
    expect(thinking.length).toBeGreaterThan(0);
    expect(errors).toEqual([]);
    expect(text.toLowerCase()).toContain("design");
  });
});
