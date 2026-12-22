/**
 * A real voice call's turns, run only by `pnpm test:live` (only this one: `pnpm
 * test:live src/lib/voice.live.test.ts`). The provider's small model, Claude Haiku 5.5,
 * hears a caller report a jammed printer and asks its questions, answered from a script,
 * until it files the request through intake. It needs ANTHROPIC_API_KEY in `.env.local`
 * and spends the key owner's credit: at most 2 questions, so at most 3 line calls (400
 * output tokens each) and 1 triage (1,500), about $0.001 and at most about $0.002. The
 * request is stored in the live tests' in-memory database, never the local one. The
 * Claude CLI has no AI SDK adapter, so it is skipped with LIVE_PROVIDER=claude.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { modelFor } from "./routing";
import { getRequest } from "./requests";
import { MAX_QUESTIONS, voiceTurn } from "./voice";
import { type Turn } from "./voice-model";

const viaCli = process.env.LIVE_PROVIDER === "claude";

const REPORT =
  "Hi, the label printer by the shipping desk on the second floor jams on every " +
  "sheet of shipping labels. We restarted it and reloaded the labels, and it still " +
  "jams. We have 40 orders to ship before the 4pm courier, so we're stuck.";

/** The caller's answers to WorkBot's questions, in order. */
const ANSWERS = [
  "It's the Zebra label printer at the shipping desk, second floor. Nothing else prints labels, so all shipping is blocked until it works.",
  "No workaround: the courier comes at 4pm today and the 40 orders need labels before then.",
];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("voice call", () => {
  it("files the caller's printer report as an open, high-priority request whose title names the printer", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const model = modelFor("chat");
    const turns: Turn[] = [{ speaker: "caller", text: REPORT }];

    for (let call = 0; call <= MAX_QUESTIONS; call++) {
      const turn = await voiceTurn(turns, model);
      console.info(`WorkBot: ${turn.say}`);
      turns.push({ speaker: "workbot", text: turn.say });
      if (turn.done) {
        console.info(`voice call: ${JSON.stringify(turn.request, null, 2)}`);
        expect(turn.request).not.toBeNull();
        const stored = await getRequest(turn.request!.id);
        expect(stored).toMatchObject({ status: "open", priority: "high" });
        expect(stored!.title).toMatch(/printer/i);
        expect(turn.say).toContain(stored!.title);
        return;
      }
      const answer = ANSWERS[call]!;
      console.info(`Caller: ${answer}`);
      turns.push({ speaker: "caller", text: answer });
    }
    throw new Error(`No request after ${MAX_QUESTIONS} questions.`);
  });
});
