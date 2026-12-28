import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import {
  checkProposal,
  dryRun,
  formatDryRun,
  PROPOSAL_ATTEMPTS,
  proposeRule,
  RefusedRule,
  ruleOptions,
} from "./rule-proposal";
import { upsertTicket, type NewTicket } from "./unified";

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A model that answers its calls with `answers` in turn, recording what each call was sent. */
function scripted(...answers: string[]) {
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      prompts.push(JSON.stringify(prompt));
      const text = answers[prompts.length - 1];
      if (text === undefined) throw new Error("No more scripted answers.");
      return {
        content: [{ type: "text", text }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
  return { model, prompts };
}

/** Fieldstone Supply's tickets about claims, which no rule routes yet. */
const CLAIMS = `rule route-claims on ticket
  when team is missing
  and title matches "\\bclaims?\\b"
  then set team to "finance"
`;

describe("proposeRule", () => {
  it("returns the rule, as the language prints it, when the first answer holds", async () => {
    const { model, prompts } = scripted(CLAIMS);
    const proposal = await proposeRule("route claims to finance", model);
    expect(proposal.text).toBe(CLAIMS);
    expect(proposal.rule).toMatchObject({ id: "route-claims", on: "ticket" });
    expect(prompts).toHaveLength(1);
    // The model is shown the grammar, the fields, the teams and the rules there are now.
    expect(prompts[0]).toMatch(/Condition = name is missing/);
    expect(prompts[0]).toMatch(/ticket: title, body/);
    expect(prompts[0]).toMatch(/The teams: .*finance/);
    expect(prompts[0]).toMatch(/rule route-finance on ticket/);
  });

  it("sends a refused first answer back with its error, and takes the corrected one", async () => {
    const { model, prompts } = scripted(
      "Here is the rule: route claims to finance",
      CLAIMS,
    );
    const proposal = await proposeRule("route claims to finance", model);
    expect(proposal.rule.id).toBe("route-claims");
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(
      /That rule is refused: The proposed rule isn't a rules file: Line 1, col 1:/,
    );
  });

  it("refuses after two refused answers, with both errors, and makes no third call", async () => {
    const teamless = CLAIMS.replace('"finance"', '"billing"');
    const { model, prompts } = scripted(teamless, teamless, CLAIMS);
    const refusal = proposeRule("route dental claims to billing", model);
    await expect(refusal).rejects.toThrow(RefusedRule);
    await expect(refusal).rejects.toThrow(
      /refused 2 times: [\s\S]*names "billing", which is no team\.[\s\S]* Then: [\s\S]*which is no team/,
    );
    expect(prompts).toHaveLength(PROPOSAL_ATTEMPTS);
  });

  it("doesn't retry a failed model call", async () => {
    const { model, prompts } = scripted();
    await expect(proposeRule("route claims", model)).rejects.toThrow(
      "No more scripted answers.",
    );
    expect(prompts).toHaveLength(1);
  });
});

describe("checkProposal", () => {
  it.each([
    [
      "a customer rule's id",
      CLAIMS.replace("route-claims", "route-finance"),
      /"route-finance" is already taken/,
    ],
    [
      "a product rule's id",
      CLAIMS.replace("route-claims", "phone-e164"),
      /already a product rule/,
    ],
    [
      "a team the customer doesn't have",
      CLAIMS.replace('"finance"', '"billing"'),
      /which is no team/,
    ],
    [
      "a pattern that isn't a regular expression",
      CLAIMS.replace("claims?", "claims("),
      /isn't a regular expression/,
    ],
    [
      "two rules",
      `${CLAIMS}\n${CLAIMS.replace("route-claims", "route-claims-2")}`,
      /holds 2 rules; write exactly one/,
    ],
    ["no rule", "# nothing\n", /holds 0 rules/],
    ["a rule in a code fence", "```\n" + CLAIMS + "```\n", /Line 1, col 1:/],
  ])("refuses %s", (_name, answer, message) => {
    expect(() => checkProposal(answer)).toThrow(message);
  });
});

describe("dryRun", () => {
  const ticket = (key: string, title: string): NewTicket => ({
    id: `github#${key}`,
    source: "github",
    key,
    title,
    body: "",
    state: "open",
    assignee: null,
    labels: [],
    link: `https://github.com/acme/tickets/issues/${key}`,
    team: null,
    priority: null,
    updated_at: new Date("2026-12-28T10:00:00Z"),
  });
  const stored = () =>
    query(`SELECT id, team, applied FROM tickets ORDER BY id`);

  beforeEach(async () => {
    await query("DELETE FROM tickets");
    await upsertTicket(ticket("1", "Dental claims are piling up"));
    await upsertTicket(ticket("2", "Printer jam on floor 2"));
  });

  it("shows what the rule alone would change on 2 stored tickets, and changes neither", async () => {
    const before = await stored();
    const { rule } = checkProposal(CLAIMS);
    const run = await dryRun(rule);
    expect(run).toEqual({
      kind: "ticket",
      seen: 2,
      changes: [
        {
          id: "github#1",
          applied: [
            { rule: "route-claims", field: "team", from: null, to: "finance" },
          ],
        },
      ],
    });
    // The printer ticket already has its team (operations), so the rule leaves it.
    expect(await stored()).toEqual(before);
    expect(formatDryRun(run)).toBe(
      'Dry run on the 2 newest stored ticket(s): 1 would change.\n- github#1: team: null → "finance"',
    );
  });
});

describe("ruleOptions", () => {
  it("reads the sentence and --approve", () => {
    expect(ruleOptions(["route claims to finance"])).toEqual({
      sentence: "route claims to finance",
      approve: false,
    });
    expect(ruleOptions(["--approve", " route claims "])).toEqual({
      sentence: "route claims",
      approve: true,
    });
  });

  it.each([
    [[], /Describe the rule in one sentence/],
    [["  "], /Describe the rule in one sentence/],
    [["route", "claims"], /one pair of quotes/],
    [["x".repeat(501)], /over 500 characters/],
    [["--force", "route"], /Unknown option/],
  ])("refuses %j", (args, message) => {
    expect(() => ruleOptions(args)).toThrow(message);
  });
});

describe("approve", () => {
  const FILE = "content/customers/fieldstone-supply.rules";
  let text: string;
  let original: string;

  beforeEach(async () => {
    vi.resetModules();
    vi.doMock("node:fs", async (load) => {
      const fs = await load<typeof import("node:fs")>();
      original = fs.readFileSync(FILE, "utf8");
      text = original;
      const ours = (file: unknown) => String(file).endsWith(FILE);
      const readFileSync = ((file: string, ...rest: [BufferEncoding]) =>
        ours(file)
          ? text
          : fs.readFileSync(file, ...rest)) as typeof fs.readFileSync;
      const appendFileSync = ((file: string, data: string) => {
        if (!ours(file)) throw new Error(`Appended to ${file}.`);
        text += data;
      }) as typeof fs.appendFileSync;
      const mocked = { ...fs, readFileSync, appendFileSync };
      return { ...mocked, default: mocked };
    });
  });

  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
  });

  it("appends the rule, leaving the rules there byte for byte, and the file still loads", async () => {
    const { approve, checkProposal } = await import("./rule-proposal");
    const { parseCustomerRules } = await import("./rules");
    const before = parseCustomerRules(original, FILE).length;

    expect(approve(checkProposal(CLAIMS))).toEqual({
      file: FILE,
      count: before + 1,
    });
    expect(text.startsWith(original)).toBe(true);
    expect(text.slice(original.length)).toBe(`\n${CLAIMS}`);
    const after = parseCustomerRules(text, FILE);
    expect(after).toHaveLength(before + 1);
    expect(after.at(-1)?.id).toBe("route-claims");
  });

  it("writes nothing when the file as it would be doesn't load", async () => {
    const { approve, checkProposal } = await import("./rule-proposal");
    const proposal = checkProposal(CLAIMS);
    // The file changed since the proposal: route-claims is now taken.
    text = `${original}\n${CLAIMS}`;
    const was = text;
    expect(() => approve(proposal)).toThrow(/"route-claims" is named twice/);
    expect(text).toBe(was);
  });
});

describe("under CUSTOMER=harbor-dental", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("CUSTOMER", "harbor-dental");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("takes a rule that routes dental claims to billing", async () => {
    const { checkProposal } = await import("./rule-proposal");
    const { rule } = checkProposal(
      CLAIMS.replace("route-claims", "route-dental-claims").replace(
        '"finance"',
        '"billing"',
      ),
    );
    expect(rule.then).toEqual([
      { type: "set", field: "team", value: "billing" },
    ]);
  });
});
