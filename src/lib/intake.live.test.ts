/**
 * A real triage, run only by `pnpm test:live` (only this one: `pnpm test:live -t
 * intake`). The provider's small model, Claude Haiku 5.5, triages a real message about a
 * printer, written like an email. It needs ANTHROPIC_API_KEY in `.env.local` and spends
 * the key owner's credit, about $0.0003, and at most about $0.001 (1,500 output tokens).
 * It triages only: nothing is stored. The Claude CLI has no AI SDK adapter, so it is
 * skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { modelFor } from "./routing";
import { triage } from "./intake";
import { TITLE_MAX_LENGTH } from "./request-model";

const viaCli = process.env.LIVE_PROVIDER === "claude";

const MESSAGE = `Hi team,

Hope you're all well. The label printer by the shipping desk on the second floor has
been jamming all morning: every sheet of shipping labels gets stuck halfway and comes out
crumpled. We've turned it off and on and reloaded the labels, but it keeps happening, and
we have about 40 orders to ship before the 4pm courier pickup.

Could someone take a look?

Thanks a lot,
Marta
Fulfilment`;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("intake triage", () => {
  it("sends a printer message to operations, high or medium, with a title naming it", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");

    const triaged = await triage(MESSAGE, modelFor("triage"));
    console.info(`intake triage: ${JSON.stringify(triaged, null, 2)}`);

    expect(triaged.team).toBe("operations");
    expect(["high", "medium"]).toContain(triaged.priority);
    expect(triaged.title.length).toBeLessThanOrEqual(TITLE_MAX_LENGTH);
    expect(triaged.title).toMatch(/printer|label/i);
  });
});
