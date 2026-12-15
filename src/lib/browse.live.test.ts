/**
 * A real browser agent run, only by `pnpm test:live` (only this one: `pnpm test:live -t
 * "browser agent"`). The provider's small model, Claude Haiku 5.5, drives a real headless
 * browser (Chrome, or Playwright's Chromium) through the legacy invoice portal in
 * src/lib/fixtures/legacy-portal.html, a local page with no network, and must report the
 * status of INV-4411 word for word. It needs ANTHROPIC_API_KEY in `.env.local` and spends
 * the key owner's credit: one call with a screenshot per step, about 5 steps and $0.002,
 * at most 10 steps and about $0.005. The Claude CLI has no AI SDK adapter, so it is
 * skipped with LIVE_PROVIDER=claude.
 */
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { browse, describeAction } from "./browse";
import { chromeBrowser } from "./browser-agent";
import { chatModel } from "./chat";

const viaCli = process.env.LIVE_PROVIDER === "claude";

const PORTAL = new URL("./fixtures/legacy-portal.html", import.meta.url);
const STATUS = "Paid on 2026-09-10 by ACH, reference FS-88213";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("browser agent", () => {
  it("finds the status of INV-4411 in the legacy portal, word for word", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    expect(fileURLToPath(PORTAL)).toMatch(/legacy-portal\.html$/);

    const start = PORTAL.toString();
    const browser = await chromeBrowser(start);
    let result;
    try {
      result = await browse(
        "Find the payment status of invoice INV-4411 and report it word for word.",
        start,
        chatModel("small"),
        browser,
        {
          maxSteps: 10,
          on: {
            step: (step) =>
              console.info(
                `${step.step}. ${describeAction(step.action)} → ${step.outcome}`,
              ),
          },
        },
      );
    } finally {
      await browser.close();
    }
    console.info(
      `browser agent: ${result.status}: ${result.text} (${result.steps.length} steps, ${result.tokens.input} tokens in, ${result.tokens.output} out)`,
    );

    expect(result.status).toBe("done");
    expect(result.text).toContain(STATUS);
    const actions = result.steps.map((step) => step.action.action);
    expect(actions).toContain("type");
    expect(
      result.steps.some(
        (step) =>
          step.action.action === "type" &&
          step.action.text.includes("INV-4411"),
      ),
    ).toBe(true);
  });
});
