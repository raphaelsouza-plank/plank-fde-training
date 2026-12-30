/**
 * One real question on a sheet, run only by `pnpm test:live` (only this one: `pnpm
 * test:live -t "sheet question"`). The analyze task's model, Claude Haiku 5.5, answers
 * how many units the 50,000-row export sold, with SQL on the real sandbox, under the
 * agent loop's limits. It needs ANTHROPIC_API_KEY in `.env.local` and spends the key
 * owner's credit: about 0.001 dollars (2 or 3 calls), at most 0.10 (the loop's dollar
 * limit; the last call may pass it). The Claude CLI has no AI SDK adapter, so it is
 * skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { exportSheet } from "./fixtures/sheets";
import { modelFor } from "./routing";
import { ask } from "./sheet-questions";
import { readSheet } from "./sheets";
import { runAs } from "./tool";

const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("sheet question", () => {
  it("answers the export's total quantity with the SQL that produced it and its rows", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const sheet = await readSheet(await exportSheet(50_000));
    const units = sheet.totals!.figures.find(
      (figure) => figure.column === "quantity",
    )!.total;

    const result = await runAs("viewer", () =>
      ask(sheet, "How many units did we sell in all?", modelFor("analyze")),
    );
    console.info(JSON.stringify(result, null, 2));

    expect(result.stopped).toBe("answered");
    expect(result.answer!.replaceAll(",", "")).toContain(String(units));
    // The figure comes from a query: a sum of quantity whose row holds it, beside
    // whatever else the model asked for in the same query.
    expect(
      result.queries.some(
        (query) =>
          query.ok &&
          /sum\s*\(\s*"?quantity"?\s*\)/i.test(query.sql) &&
          query.rows.some((row) => row.includes(units)),
      ),
    ).toBe(true);
  }, 120_000);
});
