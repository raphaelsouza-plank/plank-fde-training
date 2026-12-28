import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { customer } from "./customer";
import { printRules, readRules } from "./rule-language";
import {
  applyRules,
  normalizePhone,
  parseRules,
  RuleSchema,
  rules,
  type RuleInput,
} from "./rules";

const read = (file: string) =>
  readRules(readFileSync(file, "utf8"), file).rules as RuleInput[];
const product = { rules: read("content/rules.rules") };
const data = {
  rules: [
    ...product.rules,
    ...read("content/customers/fieldstone-supply.rules"),
  ],
};
const FILE = "content/customers/fieldstone-supply.rules";
const TEAMS = customer.teams.map((team) => team.id);

/** Parses rules as a file would hold them: written in the language first. */
const parse = (
  list: RuleInput[],
  file: string,
  teams: readonly string[],
  taken?: readonly string[],
) => parseRules(printRules(list), file, teams, taken);

describe("the product's rules, then Fieldstone Supply's", () => {
  it("has the 6 rules, the product's 2 first, the routing ones in the order finance, support, operations", () => {
    expect(product.rules.map((r) => r.id)).toEqual([
      "phone-e164",
      "company-from-email",
    ]);
    expect(rules.map((r) => r.id)).toEqual([
      "phone-e164",
      "company-from-email",
      "route-finance",
      "route-support",
      "route-operations",
      "flag-large-invoice",
    ]);
  });

  it("gives every rule a unique id", () => {
    const ids = rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names only the customer's teams, and none in the product's rules", () => {
    expect(JSON.stringify(product)).not.toMatch(/"team"|"flag"/);
    const teams = customer.teams.map((t) => t.id);
    for (const rule of rules) {
      for (const action of rule.then) {
        if (action.type === "flag") expect(teams).toContain(action.team);
        if (action.type === "set" && action.field === "team") {
          expect(teams).toContain(action.value);
        }
      }
    }
  });
});

describe("parseRules", () => {
  const rule = data.rules[2];

  it("refuses a duplicate id, naming it", () => {
    expect(() => parse([rule, rule], FILE, TEAMS)).toThrow(
      /"route-finance" is named twice/,
    );
  });

  it("refuses a routing rule to a team the customer doesn't have", () => {
    const bad: RuleInput = {
      ...rule,
      then: [{ type: "set", field: "team", value: "marketing" }],
    };
    expect(() => parse([bad], FILE, TEAMS)).toThrow(
      /names "marketing", which is no team/,
    );
  });

  it("refuses a product rule that names a team, and a customer rule that reuses a product rule's id", () => {
    expect(() => parse([rule], "content/rules.rules", [])).toThrow(
      /content\/rules\.rules is invalid[\s\S]*"route-finance" names the team "finance": a product rule names no team/,
    );
    expect(() =>
      parse([{ ...rule, id: "phone-e164" }], FILE, TEAMS, ["phone-e164"]),
    ).toThrow(/"phone-e164" is already a product rule/);
  });

  it("refuses a flag for a team the customer doesn't have", () => {
    const bad: RuleInput = {
      ...data.rules[5],
      then: [{ type: "flag", team: "legalx", reason: "Check it." }],
    };
    expect(() => parse([bad], FILE, TEAMS)).toThrow(
      /"legalx", which is no team/,
    );
  });

  it("refuses a pattern that isn't a regular expression and a kind of record that doesn't exist", () => {
    expect(() =>
      parse(
        [
          {
            ...rule,
            when: [{ type: "matches", field: "title", pattern: "(" }],
          },
        ],
        FILE,
        TEAMS,
      ),
    ).toThrow(/isn't a regular expression/);
    expect(() =>
      parseRules("rule late on tickets\n  then normalize phone\n", FILE, TEAMS),
    ).toThrow(
      /content\/customers\/fieldstone-supply\.rules is invalid[\s\S]*rules\[0\]\.on/,
    );
  });
});

describe("normalizePhone", () => {
  it.each([
    ["(555) 123-4567", "+15551234567"],
    ["555.123.4567", "+15551234567"],
    ["+1 555 123 4567", "+15551234567"],
    ["1-555-123-4567", "+15551234567"],
    ["+44 20 7946 0958", "+442079460958"],
    ["+44 7911 123456", "+447911123456"],
    ["+55 11 91234-5678", "+5511912345678"],
    ["123-4567", "+1234567"],
    ["+1234567890123456", "+1234567890123456"],
  ])("writes %s as %s", (raw, e164) => {
    expect(normalizePhone(raw)).toBe(e164);
  });

  it.each([
    "",
    "12345",
    "123-456",
    "call me",
    "555-123-4567 x12",
    "(555) 123-4567 ext 89",
    "555-123-4567 #12",
    "555-1234, 555-9876",
    "07911 123456",
    "0044 20 7946 0958",
  ])(
    "gives null for %j: a character that isn't part of a phone, fewer than 7 digits, or a leading 0 without +",
    (raw) => {
      expect(normalizePhone(raw)).toBeNull();
    },
  );

  it("reads a long run of spaces before a bad character in linear time", () => {
    const started = performance.now();
    expect(normalizePhone(" ".repeat(50_000) + "x")).toBeNull();
    expect(normalizePhone("5" + " ".repeat(50_000) + "x")).toBeNull();
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("leaves an E.164 number as it is", () => {
    expect(normalizePhone("+15551234567")).toBe("+15551234567");
  });
});

describe("applyRules, each rule alone", () => {
  it("phone-e164 rewrites a phone of 7+ digits in E.164", () => {
    expect(applyRules("contact", { phone: "(555) 123-4567" })).toEqual({
      record: { phone: "+15551234567" },
      applied: [
        {
          rule: "phone-e164",
          field: "phone",
          from: "(555) 123-4567",
          to: "+15551234567",
        },
      ],
    });
  });

  it("phone-e164 leaves a phone with fewer than 7 digits as it was", () => {
    for (const phone of ["12345", "123-456", "", "ext 12"]) {
      expect(applyRules("contact", { phone })).toEqual({
        record: { phone },
        applied: [],
      });
    }
  });

  it("company-from-email takes the company from the email's domain when there is none", () => {
    const { record, applied } = applyRules("contact", {
      email: "Jane@Acme-Supply.co.uk",
      company: "",
    });
    expect(record.company).toBe("acme-supply.co.uk");
    expect(applied).toEqual([
      {
        rule: "company-from-email",
        field: "company",
        from: "",
        to: "acme-supply.co.uk",
      },
    ]);
  });

  it("company-from-email keeps a company that is there, and skips an email it can't read", () => {
    expect(
      applyRules("contact", { email: "jane@acme.com", company: "Fieldstone" })
        .applied,
    ).toEqual([]);
    for (const email of ["jane", "jane@", "jane@localhost", 42]) {
      expect(applyRules("contact", { email }).applied).toEqual([]);
    }
  });

  it.each([
    ["route-finance", "Pay the Acme invoice", "finance"],
    ["route-support", "Customer complaint about a late delivery", "support"],
    ["route-operations", "The printer on floor 2 is jammed", "operations"],
  ])("%s routes on the title", (id, title, team) => {
    expect(applyRules("ticket", { title })).toEqual({
      record: { title, team },
      applied: [{ rule: id, field: "team", from: undefined, to: team }],
    });
  });

  it("routes on the title only, not the description", () => {
    expect(
      applyRules("ticket", {
        title: "A question",
        description: "About an invoice",
      }).applied,
    ).toEqual([]);
  });

  it("flag-large-invoice flags an invoice over 5,000 for the finance lead", () => {
    const { record, applied } = applyRules("invoice", { total: 5000.01 });
    const flags = [
      {
        team: "finance",
        reason: "An invoice over 5,000: the finance lead approves it.",
      },
    ];
    expect(record.flags).toEqual(flags);
    expect(applied).toEqual([
      {
        rule: "flag-large-invoice",
        field: "flags",
        from: undefined,
        to: flags,
      },
    ]);
  });

  it("flag-large-invoice leaves an invoice of 5,000 or less, or with no total", () => {
    for (const total of [5000, 120, null, "9000"]) {
      expect(applyRules("invoice", { total }).applied).toEqual([]);
    }
  });

  it("flag-large-invoice adds its flag once, however often the rules run", () => {
    const once = applyRules("invoice", { total: 9000 });
    expect(applyRules("invoice", once.record)).toEqual({
      record: once.record,
      applied: [],
    });
  });

  it("flag-large-invoice leaves a flags value that isn't a list as it is", () => {
    const invoice = { total: 9000, flags: "urgent" };
    expect(applyRules("invoice", invoice)).toEqual({
      record: invoice,
      applied: [],
    });
  });
});

describe("applyRules", () => {
  it("runs the routing rules in order: finance before support before operations", () => {
    expect(
      applyRules("ticket", {
        title: "Refund for a damaged order from the supplier",
      }).record.team,
    ).toBe("finance");
    expect(
      applyRules("ticket", { title: "Order arrived broken, supplier issue" })
        .record.team,
    ).toBe("support");
    expect(
      applyRules("ticket", { title: "New laptop from the supplier" }).applied,
    ).toEqual([
      {
        rule: "route-operations",
        field: "team",
        from: undefined,
        to: "operations",
      },
    ]);
  });

  it("leaves a record that already has a team alone", () => {
    const routed = { title: "Pay the invoice", team: "support" };
    expect(applyRules("ticket", routed)).toEqual({
      record: routed,
      applied: [],
    });
  });

  it("runs only the rules for the record's kind", () => {
    expect(
      applyRules("invoice", { phone: "555 123 4567", title: "Invoice" }),
    ).toEqual({
      record: { phone: "555 123 4567", title: "Invoice" },
      applied: [],
    });
  });

  it("lists every change with its rule's id, and never changes the record it is given", () => {
    const contact = Object.freeze({
      email: "sam@north-wind.com",
      phone: "555-123-4567",
    });
    const { record, applied } = applyRules("contact", contact);
    expect(contact).toEqual({
      email: "sam@north-wind.com",
      phone: "555-123-4567",
    });
    expect(record).toEqual({
      email: "sam@north-wind.com",
      phone: "+15551234567",
      company: "north-wind.com",
    });
    expect(applied).toEqual([
      {
        rule: "phone-e164",
        field: "phone",
        from: "555-123-4567",
        to: "+15551234567",
      },
      {
        rule: "company-from-email",
        field: "company",
        from: undefined,
        to: "north-wind.com",
      },
    ]);

    const flags = Object.freeze([{ team: "finance", reason: "Earlier." }]);
    const invoice = Object.freeze({ total: 9000, flags });
    const flagged = applyRules("invoice", invoice);
    expect(invoice.flags).toHaveLength(1);
    expect(flagged.record.flags).toHaveLength(2);
  });

  it("logs no change for a phone already in E.164", () => {
    expect(applyRules("contact", { phone: "+15551234567" }).applied).toEqual(
      [],
    );
  });
});

describe("a typo in a rules file", () => {
  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
  });

  it("stops the rules from loading, naming the file, the line and the column", async () => {
    vi.resetModules();
    vi.doMock("node:fs", async (original) => {
      const fs = await original<typeof import("node:fs")>();
      const readFileSync = ((file: string, ...rest: [BufferEncoding]) =>
        String(file).endsWith("fieldstone-supply.rules")
          ? 'rule route-finance on ticket\n  when team is missin\n  then set team to "finance"\n'
          : fs.readFileSync(file, ...rest)) as typeof fs.readFileSync;
      return { ...fs, readFileSync, default: { ...fs, readFileSync } };
    });
    await expect(import("./rules")).rejects.toThrow(
      /content\/customers\/fieldstone-supply\.rules isn't a rules file: Line 2, col 16:/,
    );
  });
});

describe("RuleSchema: only rules the language can write", () => {
  const base: RuleInput = {
    id: "big-invoice",
    on: "invoice",
    when: [{ type: "over", field: "total", value: 5000 }],
    then: [{ type: "flag", team: "finance", reason: "Check it." }],
  };
  const over = (value: number): RuleInput => ({
    ...base,
    when: [{ type: "over", field: "total", value }],
  });

  it.each([
    ["a number in exponent form", over(1e21), /no exponent/],
    ["a small number in exponent form", over(1e-7), /no exponent/],
    ["minus zero", over(-0), /no exponent/],
    [
      "an id that starts with a digit",
      { ...base, id: "2fa-check" },
      /starts with a letter/,
    ],
    ["an id that is a keyword", { ...base, id: "on" }, /isn't a keyword/],
    [
      "a field with a space",
      { ...base, when: [{ type: "missing", field: "first name" }] },
      /starts with a letter/,
    ],
    [
      "a field that is a keyword",
      { ...base, when: [{ type: "missing", field: "set" }] },
      /isn't a keyword/,
    ],
    [
      "a team that isn't a name",
      { ...base, then: [{ type: "flag", team: "-x", reason: "Check it." }] },
      /starts with a letter/,
    ],
  ] as [string, RuleInput, RegExp][])("refuses %s", (_name, rule, message) => {
    const result = RuleSchema.safeParse(rule);
    expect(result.success).toBe(false);
    expect(result.error?.message).toMatch(message);
  });

  it("prints every rule it accepts in a form that reads back the same", () => {
    const rules: RuleInput[] = [
      over(-12.5),
      over(0),
      {
        ...base,
        id: "a1",
        then: [{ type: "set", field: "Due_on-2", value: 3 }],
      },
    ];
    for (const rule of rules)
      expect(RuleSchema.safeParse(rule).success).toBe(true);
    expect(readRules(printRules(rules), "test.rules").rules).toEqual(rules);
  });
});
