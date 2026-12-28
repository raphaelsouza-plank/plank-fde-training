import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { printRules, readRules } from "./rule-language";
import type { RuleInput } from "./rules";

/**
 * The rule table as the JSON files held it before the language, copied here as they were:
 * the product's rules, then each customer's.
 */
const EARLIER: Record<string, RuleInput[]> = {
  product: [
    {
      id: "phone-e164",
      on: "contact",
      when: [],
      then: [
        {
          type: "normalizePhone",
          field: "phone",
        },
      ],
    },
    {
      id: "company-from-email",
      on: "contact",
      when: [
        {
          type: "missing",
          field: "company",
        },
      ],
      then: [
        {
          type: "companyFromEmail",
        },
      ],
    },
  ],
  "fieldstone-supply": [
    {
      id: "route-finance",
      on: "ticket",
      when: [
        {
          type: "missing",
          field: "team",
        },
        {
          type: "matches",
          field: "title",
          pattern:
            "\\b(invoices?|payments?|pay|refunds?|expenses?|reimburse\\w*|billing|budgets?)\\b",
        },
      ],
      then: [
        {
          type: "set",
          field: "team",
          value: "finance",
        },
      ],
    },
    {
      id: "route-support",
      on: "ticket",
      when: [
        {
          type: "missing",
          field: "team",
        },
        {
          type: "matches",
          field: "title",
          pattern:
            "\\b(complaints?|orders?|deliver\\w*|customers?|returns?)\\b",
        },
      ],
      then: [
        {
          type: "set",
          field: "team",
          value: "support",
        },
      ],
    },
    {
      id: "route-operations",
      on: "ticket",
      when: [
        {
          type: "missing",
          field: "team",
        },
        {
          type: "matches",
          field: "title",
          pattern:
            "\\b(printers?|laptops?|office|suppl\\w*|vendors?|shipping|travel|contracts?)\\b",
        },
      ],
      then: [
        {
          type: "set",
          field: "team",
          value: "operations",
        },
      ],
    },
    {
      id: "flag-large-invoice",
      on: "invoice",
      when: [
        {
          type: "over",
          field: "total",
          value: 5000,
        },
      ],
      then: [
        {
          type: "flag",
          team: "finance",
          reason: "An invoice over 5,000: the finance lead approves it.",
        },
      ],
    },
  ],
  "harbor-dental": [
    {
      id: "route-billing",
      on: "ticket",
      when: [
        {
          type: "missing",
          field: "team",
        },
        {
          type: "matches",
          field: "title",
          pattern:
            "\\b(invoices?|payments?|insurance|claims?|refunds?|billing)\\b",
        },
      ],
      then: [
        {
          type: "set",
          field: "team",
          value: "billing",
        },
      ],
    },
    {
      id: "route-clinical",
      on: "ticket",
      when: [
        {
          type: "missing",
          field: "team",
        },
        {
          type: "matches",
          field: "title",
          pattern:
            "\\b(chairs?|x-rays?|steriliz\\w*|sterilis\\w*|instruments?|autoclaves?)\\b",
        },
      ],
      then: [
        {
          type: "set",
          field: "team",
          value: "clinical",
        },
      ],
    },
    {
      id: "flag-large-invoice",
      on: "invoice",
      when: [
        {
          type: "over",
          field: "total",
          value: 2000,
        },
      ],
      then: [
        {
          type: "flag",
          team: "billing",
          reason: "An invoice over 2,000: the practice manager approves it.",
        },
      ],
    },
  ],
};

const FILES: Record<string, string> = {
  product: "content/rules.rules",
  "fieldstone-supply": "content/customers/fieldstone-supply.rules",
  "harbor-dental": "content/customers/harbor-dental.rules",
};

const read = (text: string) =>
  readRules(text, "test.rules").rules as RuleInput[];
const one = (text: string) => read(text)[0];

describe("readRules: every production", () => {
  it("reads the empty text, and a file of comments only, as no rules", () => {
    expect(read("")).toEqual([]);
    expect(read("# nothing yet\n\n   # still nothing\n")).toEqual([]);
  });

  it("reads a rule with no condition, which always holds", () => {
    expect(one("rule phone-e164 on contact\n  then normalize phone")).toEqual({
      id: "phone-e164",
      on: "contact",
      when: [],
      then: [{ type: "normalizePhone", field: "phone" }],
    });
  });

  it("reads `is missing`, `matches` and `over`, joined by `and`", () => {
    expect(
      one(
        'rule r on ticket when team is missing and title matches "x" and total over -2.5 then normalize phone',
      ).when,
    ).toEqual([
      { type: "missing", field: "team" },
      { type: "matches", field: "title", pattern: "x" },
      { type: "over", field: "total", value: -2.5 },
    ]);
  });

  it("reads `set` with a string, a number, true and false", () => {
    expect(
      one(
        'rule r on ticket then set team to "finance" and set total to 12 and set urgent to true and set done to false',
      ).then,
    ).toEqual([
      { type: "set", field: "team", value: "finance" },
      { type: "set", field: "total", value: 12 },
      { type: "set", field: "urgent", value: true },
      { type: "set", field: "done", value: false },
    ]);
  });

  it("reads `company from email` and `flag … because …`", () => {
    expect(
      one(
        'rule r on invoice then company from email and flag finance because "Too big."',
      ).then,
    ).toEqual([
      { type: "companyFromEmail" },
      { type: "flag", team: "finance", reason: "Too big." },
    ]);
  });

  it("reads several rules in order, with comments and line breaks anywhere between words", () => {
    expect(
      read(
        "# first\nrule a on contact # trailing\n  then normalize phone\n\nrule b\n on\n contact then\n company from email\n",
      ).map((rule) => rule.id),
    ).toEqual(["a", "b"]);
  });
});

describe("readRules: strings", () => {
  it('decodes \\" and \\\\, and keeps the backslash of any other escape', () => {
    expect(
      one(
        String.raw`rule r on ticket when title matches "\b(a|b)\b \" \\ \d" then normalize phone`,
      ).when[0],
    ).toEqual({
      type: "matches",
      field: "title",
      pattern: String.raw`\b(a|b)\b " \ \d`,
    });
  });

  it("refuses a string left open, or one that runs past the end of its line", () => {
    expect(() => read('rule r on ticket then set team to "finance')).toThrow(
      /line 1/i,
    );
    expect(() => read('rule r on ticket then set team to "fin\nance"')).toThrow(
      /line 1/i,
    );
  });
});

describe("readRules: mistakes, with their line and column", () => {
  it("names the file, the line and the column of a typo", () => {
    const text =
      'rule route-finance on ticket\n  when team is missing\n  and title matchs "x"\n  then set team to "finance"\n';
    expect(() => readRules(text, "content/rules.rules")).toThrow(
      /^content\/rules\.rules isn't a rules file: Line 3, col 13:/,
    );
  });

  it("refuses a keyword as a name, where it stands", () => {
    expect(() => read("rule on on contact then normalize phone")).toThrow(
      /Line 1, col 6/,
    );
    expect(() => read("rule r on contact then normalize then")).toThrow(
      /Line 1, col 34/,
    );
  });

  it("takes a name that only starts with a keyword", () => {
    expect(one("rule rules on contact then normalize phone_number").id).toBe(
      "rules",
    );
  });

  it("refuses a rule with no action, and text after the last rule", () => {
    expect(() => read("rule r on contact when team is missing")).toThrow(
      /Line 1, col 39/,
    );
    expect(() => read("rule r on contact then normalize phone\nhello")).toThrow(
      /Line 2, col 1/,
    );
  });
});

describe("printRules", () => {
  it("prints nothing for no rules, and one block a rule, ending with a line break", () => {
    expect(printRules([])).toBe("");
    expect(printRules(EARLIER.product)).toBe(
      "rule phone-e164 on contact\n  then normalize phone\n\nrule company-from-email on contact\n  when company is missing\n  then company from email\n",
    );
  });

  it("escapes a quote, and a backslash only where it would read as an escape", () => {
    const rule: RuleInput = {
      id: "r",
      on: "ticket",
      when: [{ type: "matches", field: "title", pattern: '\\b"\\\\d\\' }],
      then: [{ type: "flag", team: "finance", reason: 'Say "hi"' }],
    };
    const text = printRules([rule]);
    expect(text).toContain('matches "\\b\\"\\\\\\d\\\\"');
    expect(read(text)).toEqual([rule]);
  });

  it("refuses a line break in a string, which the language can't hold", () => {
    expect(() =>
      printRules([
        {
          id: "r",
          on: "invoice",
          when: [],
          then: [{ type: "flag", team: "finance", reason: "two\nlines" }],
        },
      ]),
    ).toThrow(/line break/);
  });
});

describe("the rule table", () => {
  it.each(Object.keys(EARLIER))(
    "keeps %s's earlier rules: printed, then read, they are the same table",
    (name) => {
      expect(read(printRules(EARLIER[name]))).toEqual(EARLIER[name]);
    },
  );

  it.each(Object.keys(FILES))(
    "reads %s's rules file as the earlier table, rule for rule and in order",
    (name) => {
      const file = FILES[name];
      expect(readRules(readFileSync(file, "utf8"), file).rules).toEqual(
        EARLIER[name],
      );
    },
  );

  it("counts 6 rules for Fieldstone Supply and 3 of Harbor Dental's own", () => {
    expect(EARLIER.product.length + EARLIER["fieldstone-supply"].length).toBe(
      6,
    );
    expect(EARLIER["harbor-dental"]).toHaveLength(3);
  });
});
