/**
 * A real round trip, run only by `pnpm test:live` (only the memory checks: `pnpm
 * test:live -t memory`). A smoke test: one question to POST /api/chat from a browser
 * with a visitor id, answered on the small model (CHAT_MODEL, Claude Haiku 5.5 unless
 * `.env.local` sets it), then, as once the response has gone out, the small model picks
 * facts to keep: at least one must be stored. It needs ANTHROPIC_API_KEY in `.env.local`
 * and spends the key owner's credit, about $0.0003. Skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { listMemories } from "@/lib/memory";
import { ANTHROPIC_MODELS } from "@/lib/providers";

import { POST } from "./route";

const viaCli = process.env.LIVE_PROVIDER === "claude";
const VISITOR = "0b6b4b8e-3c1f-4d2a-9e5f-7a8b9c0d1e2f";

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

describe.skipIf(viaCli)("memory round trip", () => {
  it("stores at least one memory after a real reply", async () => {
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
          id: "live-memory",
          messages: [
            {
              id: "m1",
              role: "user",
              parts: [
                {
                  type: "text",
                  text: "I'm on the design team. Reply with just: OK.",
                },
              ],
            },
          ],
        }),
      }),
    );
    expect(response.status).toBe(200);
    await response.text();
    for (const callback of pending.callbacks.splice(0)) await callback();

    const memories = await listMemories(VISITOR);
    console.info(
      `memory round trip: ${JSON.stringify(memories.map((m) => m.text))}`,
    );
    expect(memories.length).toBeGreaterThan(0);
  });
});
