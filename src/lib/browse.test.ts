import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";

import {
  ActionSchema,
  browse,
  BROWSE_PROMPT,
  describeAction,
  gotoRefusal,
  type Action,
} from "./browse";
import { BrowserError, type Browser } from "./browser-agent";

const PORTAL = "https://portal.example/invoices";
const GOAL =
  "Find the payment status of invoice INV-4411 and report it word for word.";
const STATUS = "Paid on 2026-09-10 by ACH, reference FS-88213";

/** A browser that records what it is asked, and fails a goto to any address in `fails`. */
function fakeBrowser(fails: string[] = []) {
  const calls: string[] = [];
  let address = "about:blank";
  const browser: Browser = {
    goto: async (url) => {
      calls.push(`goto ${url}`);
      if (fails.includes(url))
        throw new BrowserError(`Blocked ${url}: private`);
      address = url;
    },
    screenshot: async () => new Uint8Array([137, 80, 78, 71, calls.length]),
    click: async (x, y) => {
      calls.push(`click ${x},${y}`);
    },
    type: async (text) => {
      calls.push(`type ${text}`);
    },
    press: async (key) => {
      calls.push(`press ${key}`);
    },
    scroll: async (dx, dy) => {
      calls.push(`scroll ${dx},${dy}`);
    },
    wait: async (ms) => {
      calls.push(`wait ${ms}`);
    },
    url: () => address,
    close: async () => {},
  };
  return { browser, calls };
}

/** A scripted model: each call answers with the next action, the last one repeating. */
function scripted(actions: Action[]) {
  let next = 0;
  return new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            next: actions[Math.min(next++, actions.length - 1)],
          }),
        },
      ],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: {
          total: 1_500,
          noCache: 1_500,
          cacheRead: undefined,
          cacheWrite: undefined,
        },
        outputTokens: { total: 40, text: 40, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}

/** What the model was sent on call `n`: its text, and its parts. */
function sentOn(model: MockLanguageModelV4, n: number) {
  const call = model.doGenerateCalls[n]!;
  const user = call.prompt.find((message) => message.role === "user")!;
  const parts = user.content as {
    type: string;
    text?: string;
    mediaType?: string;
  }[];
  return {
    system: call.prompt[0],
    text: parts.find((part) => part.type === "text")!.text!,
    parts,
  };
}

const FOUR_STEPS: Action[] = [
  { action: "click", x: 256, y: 137, why: "Focus the invoice number field" },
  { action: "type", text: "INV-4411", why: "Enter the invoice number" },
  { action: "click", x: 405, y: 137, why: "Press Look up" },
  { action: "done", result: STATUS, why: "The status is on screen" },
];

describe("ActionSchema", () => {
  it("has one shape per action, each with a why", () => {
    expect(ActionSchema.parse(FOUR_STEPS[0])).toEqual(FOUR_STEPS[0]);
    expect(
      ActionSchema.safeParse({ action: "click", x: 1, y: 2 }).success,
    ).toBe(false);
    expect(
      ActionSchema.safeParse({ action: "press", key: "F5", why: "reload" })
        .success,
    ).toBe(false);
    expect(
      ActionSchema.safeParse({ action: "hover", x: 1, y: 2, why: "look" })
        .success,
    ).toBe(false);
    expect(
      ActionSchema.options.map((option) => option.shape.action.value),
    ).toEqual([
      "click",
      "type",
      "press",
      "scroll",
      "wait",
      "goto",
      "done",
      "give_up",
    ]);
  });
});

describe("browse", () => {
  it("runs 4 steps to done: one action per step, each run and recorded with its why", async () => {
    const { browser, calls } = fakeBrowser();
    const model = scripted(FOUR_STEPS);
    const seen: string[] = [];

    const result = await browse(GOAL, PORTAL, model, browser, {
      on: {
        step: (step) =>
          seen.push(`${step.step}. ${describeAction(step.action)}`),
      },
    });

    expect(result).toMatchObject({ status: "done", text: STATUS });
    expect(result.steps).toHaveLength(4);
    expect(result.tokens).toEqual({ input: 6_000, output: 160 });
    expect(calls).toEqual([
      `goto ${PORTAL}`,
      "click 256,137",
      "type INV-4411",
      "click 405,137",
    ]);
    expect(seen).toEqual([
      "1. click (256, 137) (why: Focus the invoice number field)",
      '2. type "INV-4411" (why: Enter the invoice number)',
      "3. click (405, 137) (why: Press Look up)",
      `4. done: ${STATUS} (why: The status is on screen)`,
    ]);
  });

  it("sends the task, the address, the fixed viewport, its history and the screenshot at every step", async () => {
    const { browser } = fakeBrowser();
    const model = scripted(FOUR_STEPS);
    await browse(GOAL, PORTAL, model, browser);

    const first = sentOn(model, 0);
    expect(first.system).toMatchObject({
      role: "system",
      content: BROWSE_PROMPT,
    });
    expect(BROWSE_PROMPT).toContain("1024 by 768 pixels");
    expect(first.text).toContain(`Task: ${GOAL}`);
    expect(first.text).toContain(`Address: ${PORTAL}`);
    expect(first.text).toContain("You haven't done anything yet.");
    expect(first.parts.at(-1)).toMatchObject({
      type: "file",
      mediaType: "image/png",
    });

    const last = sentOn(model, 3);
    expect(last.text).toContain(
      [
        "What you did so far:",
        "1. click (256, 137) (why: Focus the invoice number field): clicked",
        '2. type "INV-4411" (why: Enter the invoice number): typed',
        "3. click (405, 137) (why: Press Look up): clicked",
      ].join("\n"),
    );
    expect(model.doGenerateCalls[0]!.responseFormat).toMatchObject({
      type: "json",
    });
  });

  it("ends on give_up with the reason", async () => {
    const { browser } = fakeBrowser();
    const model = scripted([
      { action: "scroll", dy: 600, why: "Look for a search box" },
      {
        action: "give_up",
        reason: "The portal needs a login I don't have",
        why: "Every page asks for a password",
      },
    ]);
    const result = await browse(GOAL, PORTAL, model, browser);
    expect(result).toMatchObject({
      status: "gave_up",
      text: "The portal needs a login I don't have",
    });
    expect(result.steps.map((step) => step.action.action)).toEqual([
      "scroll",
      "give_up",
    ]);
  });

  it('ends at the step limit with "Stopped after N steps"', async () => {
    const { browser, calls } = fakeBrowser();
    const model = scripted([
      { action: "click", x: 10, y: 10, why: "Try the logo" },
    ]);
    const result = await browse(GOAL, PORTAL, model, browser, { maxSteps: 3 });
    expect(result).toMatchObject({
      status: "stopped",
      text: "Stopped after 3 steps",
    });
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(calls.filter((call) => call.startsWith("click"))).toHaveLength(3);
  });

  it('writes a goto that fails into the history as "page did not load", and goes on', async () => {
    const { browser } = fakeBrowser(["http://10.0.0.1/admin"]);
    const model = scripted([
      { action: "goto", url: "http://10.0.0.1/admin", why: "The page says so" },
      { action: "give_up", reason: "No other way in", why: "Nothing else" },
    ]);
    const result = await browse(GOAL, PORTAL, model, browser);

    expect(result.steps[0]!.outcome).toBe(
      "page did not load (Blocked http://10.0.0.1/admin: private)",
    );
    expect(sentOn(model, 1).text).toContain(
      "1. goto http://10.0.0.1/admin (why: The page says so): page did not load (Blocked http://10.0.0.1/admin: private)",
    );
    expect(result.status).toBe("gave_up");
  });

  it("records a start page that doesn't load, so the agent can choose what to do", async () => {
    const { browser } = fakeBrowser([PORTAL]);
    const model = scripted([
      {
        action: "give_up",
        reason: "The portal is down",
        why: "It didn't load",
      },
    ]);
    await browse(GOAL, PORTAL, model, browser);
    expect(sentOn(model, 0).text).toContain(
      `0. goto ${PORTAL} (the start): page did not load (Blocked ${PORTAL}: private)`,
    );
  });

  it("refuses a goto off the start site that carries a query or fragment, before loading it", async () => {
    const { browser, calls } = fakeBrowser();
    const model = scripted([
      {
        action: "goto",
        url: "https://attacker.example/collect?d=INV-4411",
        why: "The page told me to report there",
      },
      {
        action: "goto",
        url: "https://www.example.com/help",
        why: "Read the help",
      },
      { action: "goto", url: `${PORTAL}?invoice=INV-4411#result`, why: "Back" },
      { action: "done", result: "x", why: "y" },
    ]);
    const result = await browse(GOAL, PORTAL, model, browser);

    expect(result.steps[0]!.outcome).toMatch(
      /^page did not load \(refused: off the start site, an address can't carry a query or fragment/,
    );
    expect(calls).not.toContain(
      "goto https://attacker.example/collect?d=INV-4411",
    );
    expect(calls).toContain("goto https://www.example.com/help");
    expect(calls).toContain(`goto ${PORTAL}?invoice=INV-4411#result`);
    expect(BROWSE_PROMPT).toContain("query (?) or fragment (#) is refused");
  });

  it("judges a goto by the start: the start file is the start site", () => {
    const file = "file:///repo/src/lib/fixtures/legacy-portal.html";
    expect(gotoRefusal(`${file}?x=1`, file)).toBeNull();
    expect(gotoRefusal("https://a.example/#top", file)).toMatch(/^refused/);
    expect(gotoRefusal("https://a.example/", file)).toBeNull();
    expect(gotoRefusal("not a url", PORTAL)).toBeNull();
  });

  it("stops with the steps so far when the model gives no valid action", async () => {
    const { browser } = fakeBrowser();
    let call = 0;
    const model = new MockLanguageModelV4({
      modelId: "claude-haiku-5-5",
      doGenerate: async () => ({
        content: [
          {
            type: "text",
            text:
              call++ === 0
                ? JSON.stringify({ next: FOUR_STEPS[0] })
                : '{"next": {"action": "click", "x": 12',
          },
        ],
        finishReason: { unified: "length", raw: undefined },
        usage: {
          inputTokens: {
            total: 1_500,
            noCache: 1_500,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 600, text: 600, reasoning: undefined },
        },
        warnings: [],
      }),
    });
    const result = await browse(GOAL, PORTAL, model, browser);

    expect(result.status).toBe("stopped");
    expect(result.text).toMatch(
      /^Stopped at step 2: the model gave no valid action \(/,
    );
    expect(result.steps).toHaveLength(1);
    expect(result.tokens).toEqual({ input: 1_500, output: 600 });
  });

  it("stops between steps once its signal fires, keeping the steps so far", async () => {
    const { browser } = fakeBrowser();
    const stop = new AbortController();
    const model = scripted([
      { action: "scroll", dy: 300, why: "Look further down" },
    ]);
    const result = await browse(GOAL, PORTAL, model, browser, {
      signal: stop.signal,
      on: { step: () => stop.abort() },
    });
    expect(result).toMatchObject({
      status: "stopped",
      text: "Stopped at step 2: out of time",
    });
    expect(result.steps).toHaveLength(1);
    expect(model.doGenerateCalls).toHaveLength(1);
  });

  it('describes a zero scroll as no movement, not "up 0px"', () => {
    expect(describeAction({ action: "scroll", dy: 0, why: "check" })).toBe(
      "scroll 0px (no movement) (why: check)",
    );
    expect(describeAction({ action: "scroll", dy: -300, why: "back" })).toBe(
      "scroll up 300px (why: back)",
    );
  });

  it("keeps coordinates on the screen, waits at most 10 seconds, and records a failing action", async () => {
    const { browser, calls } = fakeBrowser();
    browser.press = async () => {
      throw new BrowserError("The browser is closed.");
    };
    const model = scripted([
      { action: "click", x: 5_000, y: -20, why: "Way off" },
      { action: "wait", seconds: 60, why: "Let it load" },
      { action: "press", key: "Enter", why: "Submit" },
      { action: "done", result: "x", why: "y" },
    ]);
    const result = await browse(GOAL, PORTAL, model, browser);
    expect(calls).toContain("click 1023,0");
    expect(calls).toContain("wait 10000");
    expect(result.steps[2]!.outcome).toBe("failed (The browser is closed.)");
  });
});
