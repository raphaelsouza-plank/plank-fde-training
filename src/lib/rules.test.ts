import { describe, expect, it } from "vitest";

import data from "../../content/rules.json" with { type: "json" };
import { customer } from "./customer";
import { applyRules, normalizePhone, parseRules, rules } from "./rules";

describe("content/rules.json", () => {
  it("has the 6 rules, the routing ones in the order finance, support, operations", () => {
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

  it("names only teams in content/customer.json", () => {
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
    expect(() => parseRules({ rules: [rule, rule] })).toThrow(
      /"route-finance" is named twice/,
    );
  });

  it("refuses a routing rule to a team the customer doesn't have", () => {
    const bad = {
      ...rule,
      then: [{ type: "set", field: "team", value: "marketing" }],
    };
    expect(() => parseRules({ rules: [bad] })).toThrow(
      /names "marketing", which is no team/,
    );
  });

  it("refuses a flag for a team the customer doesn't have", () => {
    const bad = {
      ...data.rules[5],
      then: [{ type: "flag", team: "legalx", reason: "Check it." }],
    };
    expect(() => parseRules({ rules: [bad] })).toThrow(
      /"legalx", which is no team/,
    );
  });

  it("refuses a pattern that isn't a regular expression and an unknown condition", () => {
    expect(() =>
      parseRules({
        rules: [
          {
            ...rule,
            when: [{ type: "matches", field: "title", pattern: "(" }],
          },
        ],
      }),
    ).toThrow(/isn't a regular expression/);
    expect(() =>
      parseRules({
        rules: [
          { ...rule, when: [{ type: "under", field: "total", value: 1 }] },
        ],
      }),
    ).toThrow(/content\/rules.json is invalid/);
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
    expect(applyRules("request", { title })).toEqual({
      record: { title, team },
      applied: [{ rule: id, field: "team", from: undefined, to: team }],
    });
  });

  it("routes on the title only, not the description", () => {
    expect(
      applyRules("request", {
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
      applyRules("request", {
        title: "Refund for a damaged order from the supplier",
      }).record.team,
    ).toBe("finance");
    expect(
      applyRules("request", { title: "Order arrived broken, supplier issue" })
        .record.team,
    ).toBe("support");
    expect(
      applyRules("request", { title: "New laptop from the supplier" }).applied,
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
    expect(applyRules("request", routed)).toEqual({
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
