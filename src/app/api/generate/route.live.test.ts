/**
 * A real call, run only by `pnpm test:live` (only this one: `pnpm test:live -t "generated view"`).
 * It stores a request, asks POST /api/generate for a dashboard on Anthropic's small
 * model, Claude Haiku 5.5 (ROUTES puts it first for generate, unless `.env.local` sets
 * ROUTES), and reads
 * the JSON patch stream: it must set the root, use a chart or a table, and show the
 * stored request's title. It needs ANTHROPIC_API_KEY in `.env.local` and spends the key
 * owner's credit, a few tenths of a cent. The database is in memory. The Claude CLI has
 * no AI SDK adapter, so it is skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { createRequest } from "@/lib/requests";
import { modelIdFor } from "@/lib/routing";

import { POST } from "./route";

// The routing module reads ROUTES when it loads, before the test body: the small model,
// as this check always ran on. Tests may read the environment; app code goes through
// src/lib/config.ts.
vi.hoisted(() => {
  process.env.ROUTES ??= "generate=anthropic/small";
});
const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("generated view", () => {
  it("streams a dashboard with the root, a chart or table, and a stored request's title", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    vi.stubEnv("CHAT_API_SECRET", "live-test-secret");
    const title = "Replace the broken badge printer";
    await createRequest({ title, team: "operations", priority: "urgent" });

    const response = await POST(
      new Request("http://localhost/api/generate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer live-test-secret",
        },
        body: JSON.stringify({
          prompt:
            "A dashboard of the requests: counts by team, and a table of the latest ones with their titles.",
        }),
      }),
    );
    expect(response.status).toBe(200);
    const text = await response.text();

    const patches = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("{"))
      .map(
        (line) =>
          JSON.parse(line) as { op: string; path: string; value: unknown },
      );
    const types = patches
      .filter((patch) => patch.path.startsWith("/elements/"))
      .map((patch) => (patch.value as { type?: string })?.type);
    console.info(
      `${modelIdFor("generate")}: ${patches.length} patches; first ${JSON.stringify(patches[0])}\n` +
        `components: ${types.join(", ")}\n` +
        `title in stream: ${text.includes(title)}`,
    );

    expect(patches[0]).toMatchObject({ op: "add", path: "/root" });
    expect(
      types.some((type) =>
        /^(BarChart|LineChart|PieChart|Table)$/.test(type ?? ""),
      ),
    ).toBe(true);
    expect(text).toContain(title);
  });
});
