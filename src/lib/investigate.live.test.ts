/**
 * A real investigation, run only by `pnpm test:live` (only this one: `pnpm test:live -t
 * investigation`). One agent on the investigate task's model, Claude Haiku 5.5, reads a
 * public store page (books.toscrape.com, a practice shop made to be read by programs),
 * then the vendor onboarding manual, and reports whether an order from that new vendor
 * needs Finance approval, within 0.25 dollars and 150 seconds. It needs ANTHROPIC_API_KEY
 * in `.env.local` and spends the key owner's credit, about 0.005 dollars and at most
 * about 0.25 (its dollar limit; the last call may pass it). No search key is passed, so
 * web_search isn't offered. The Claude CLI has no AI SDK adapter, so it is skipped with
 * LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatEntry } from "./chat-commands";
import { investigate, type Entry } from "./investigate";
import { modelFor } from "./routing";

const viaCli = process.env.LIVE_PROVIDER === "claude";

const PAGE =
  "https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("investigation", () => {
  it("cites a new vendor's store page and the vendor onboarding manual's 1,000-dollar Finance rule, under 0.30 dollars", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");

    const result = await investigate(
      `We want to order 25 copies of the book on ${PAGE}, from a shop we have never bought from. What does one copy cost there, and does our policy on buying from a new vendor need Finance approval for the order?`,
      modelFor("investigate"),
      {
        braveSearchApiKey: null,
        limits: { dollars: 0.25, time: 150_000 },
        on: { log: (entry) => console.info(formatEntry(entry)) },
      },
    );
    console.info(result.report);
    console.info(`investigation: ${result.total.toFixed(6)} dollars`);

    const tools = result.log.filter(
      (entry): entry is Extract<Entry, { kind: "tool" }> =>
        entry.kind === "tool",
    );
    expect(result.stopped).toBe("answered");
    // The web first, while it is open, then the documents.
    expect(tools).toContainEqual(
      expect.objectContaining({ name: "read_url", failed: false }),
    );
    expect(tools).toContainEqual(
      expect.objectContaining({
        name: "cat",
        input: {
          path: expect.stringMatching(/^manuals\/buying-from-a-new-vendor/),
        },
        failed: false,
      }),
    );
    expect(result.report).toContain("51.77");
    expect(result.report).toMatch(/1,?000/);
    expect(result.report).toContain("source: https://books.toscrape.com/");
    expect(result.report).toMatch(/source: manuals\/buying-from-a-new-vendor/);
    expect(result.total).toBeLessThan(0.3);
  });
});
