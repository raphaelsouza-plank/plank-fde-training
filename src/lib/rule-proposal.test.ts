import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "./db";
import { saveDocument } from "./documents";
import {
  checkProposal,
  dryRun,
  formatDryRun,
  isYes,
  PROPOSAL_ATTEMPTS,
  proposeRule,
  RefusedRule,
  ruleOptions,
} from "./rule-proposal";
import { createRequest } from "./requests";
import { rules } from "./rules";
import { upsertContact, upsertTicket, type NewTicket } from "./unified";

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
function scripted(...answers: (string | Error)[]) {
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      prompts.push(JSON.stringify(prompt));
      const text = answers[prompts.length - 1];
      if (text === undefined) throw new Error("No more scripted answers.");
      if (text instanceof Error) throw text;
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

  it("doesn't retry a call the provider failed with a retryable error", async () => {
    const overloaded = new APICallError({
      message: "The provider answered 529.",
      url: "https://api.anthropic.com/v1/messages",
      requestBodyValues: {},
      statusCode: 529,
      isRetryable: true,
    });
    const { model, prompts } = scripted(overloaded, CLAIMS, CLAIMS);
    await expect(proposeRule("route claims", model)).rejects.toThrow(
      "The provider answered 529.",
    );
    expect(prompts).toHaveLength(1);
  });

  it("runs on the generate route's first model", async () => {
    // A fake key: the model is only built here, never called.
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-test");
    vi.resetModules();
    try {
      const { proposalModel } = await import("./rule-proposal");
      const { modelIdFor } = await import("./routing");
      const model = proposalModel();
      expect(typeof model === "string" ? model : model.modelId).toBe(
        modelIdFor("generate"),
      );
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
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
      /"route-finance" is named twice/,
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
    [
      "a field a ticket doesn't keep",
      CLAIMS.replace("set team", "set colour"),
      /A ticket has no field "colour": use one of title/,
    ],
    [
      "a condition on a field a ticket doesn't keep",
      CLAIMS.replace("when team", "when owner"),
      /no field "owner"/,
    ],
    [
      "a flag on a ticket",
      CLAIMS.replace(
        'set team to "finance"',
        'flag finance because "Check it."',
      ),
      /A ticket keeps no flags/,
    ],
    [
      "company from email on a ticket",
      CLAIMS.replace('set team to "finance"', "company from email"),
      /works only on a contact/,
    ],
    [
      "a nested repeat",
      CLAIMS.replace("\\bclaims?\\b", "(a+)+$"),
      /repeats a group that repeats inside it/,
    ],
    [
      "a nested bounded repeat",
      CLAIMS.replace("\\bclaims?\\b", "(\\w*){2,}"),
      /repeats a group/,
    ],
    [
      "a pattern over 200 characters",
      CLAIMS.replace("claims?", "x".repeat(201)),
      /over 200 characters/,
    ],
  ])("refuses %s", (_name, answer, message) => {
    expect(() => checkProposal(answer)).toThrow(message);
  });

  it("takes every pattern the rules files hold now, written as a new rule", () => {
    const patterns = rules.flatMap((rule) =>
      rule.when.flatMap((c) =>
        c.type === "matches" ? [c.pattern.source] : [],
      ),
    );
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      const answer = CLAIMS.replace(
        "\\bclaims?\\b",
        pattern.replaceAll("\\", "\\\\").replaceAll('"', '\\"'),
      );
      expect(() => checkProposal(answer)).not.toThrow();
    }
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

describe("dryRun on contacts and invoices", () => {
  beforeEach(async () => {
    await query("DELETE FROM contacts");
    await query("DELETE FROM requests");
  });

  it("leaves out a change to a contact field that already holds a value, as a store would", async () => {
    const contact = (id: string, company: string | null) => ({
      id,
      source: "github" as const,
      name: id,
      email: null,
      phone: null,
      company,
    });
    await upsertContact(contact("github#ana", "Acme"));
    await upsertContact(contact("github#bo", null));
    const { rule } = checkProposal(`rule company-default on contact
  when company is missing
  then set company to "Fieldstone"
`);
    const run = await dryRun(rule);
    expect(run.changes).toEqual([
      {
        id: "github#bo",
        applied: [
          {
            rule: "company-default",
            field: "company",
            from: null,
            to: "Fieldstone",
          },
        ],
      },
    ]);
    expect(formatDryRun(run)).toMatch(
      /^Dry run on the first 2 stored contact\(s\) by id: 1 would change\./,
    );

    const always = checkProposal(`rule company-always on contact
  then set company to "Fieldstone"
`);
    // Ana keeps Acme when she is stored again, so only Bo's change is listed.
    expect((await dryRun(always.rule)).changes.map((c) => c.id)).toEqual([
      "github#bo",
    ]);
  });

  it("applies an invoice rule to the stored invoice's record", async () => {
    const request = await createRequest({
      title: "Pay Lumen",
      team: "finance",
      priority: "low",
    });
    const saved = await saveDocument({
      requestId: request.id,
      type: "invoice",
      name: "invoice.pdf",
      data: { vendor: "Lumen Supply", currency: "USD", total: 1200 },
      confidence: {},
      review: [],
    });
    const { rule } = checkProposal(`rule flag-over-1000 on invoice
  when total over 1000
  then flag finance because "Over 1,000."
`);
    expect(await dryRun(rule)).toMatchObject({
      kind: "invoice",
      seen: 1,
      changes: [
        { id: saved.id, applied: [{ rule: "flag-over-1000", field: "flags" }] },
      ],
    });
  });
});

describe("isYes", () => {
  it.each([
    ["y", true],
    ["Yes", true],
    [" YES ", true],
    ["", false],
    ["n", false],
    ["yep", false],
  ])("reads %j as %s", (answer, yes) => {
    expect(isYes(answer)).toBe(yes);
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

  it.each([
    ["without a final line break", (t: string) => t.trimEnd(), "\n\n"],
    [
      "with Windows line breaks",
      (t: string) => t.replaceAll("\n", "\r\n"),
      "\n",
    ],
    ["empty", () => "", ""],
  ])(
    "appends to a file %s, leaving its bytes as they were",
    async (_name, shape, gap) => {
      const { approve, checkProposal } = await import("./rule-proposal");
      const { parseCustomerRules } = await import("./rules");
      text = shape(original);
      const was = text;
      const before = parseCustomerRules(was, FILE).length;
      expect(approve(checkProposal(CLAIMS)).count).toBe(before + 1);
      expect(text).toBe(`${was}${gap}${CLAIMS}`);
      expect(parseCustomerRules(text, FILE).at(-1)?.id).toBe("route-claims");
    },
  );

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
