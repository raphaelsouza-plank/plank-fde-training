import { describe, expect, it } from "vitest";

import data from "../../content/rules.json" with { type: "json" };
import { customer } from "./customer";
import { applyRules, normalizePhone, parseRules, rules } from "./rules";

/** Only the rule with this id, so a test checks that rule alone. */
function only(id: string) {
  const rule = rules.find((r) => r.id === id);
  if (!rule) throw new Error(`No rule ${id}`);
  return [rule];
}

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
    ["0044 20 7946 0958", "+442079460958"],
    ["+55 11 91234-5678", "+5511912345678"],
    ["123-4567", "+1234567"],
  ])("writes %s as %s", (raw, e164) => {
    expect(normalizePhone(raw)).toBe(e164);
  });

  it.each(["", "12345", "123-456", "call me", "+1234567890123456"])(
    "gives null for %j, which has fewer than 7 digits or more than 15",
    (raw) => {
      expect(normalizePhone(raw)).toBeNull();
    },
  );

  it("leaves an E.164 number as it is", () => {
    expect(normalizePhone("+15551234567")).toBe("+15551234567");
  });
});

describe("applyRules, each rule alone", () => {
  it("phone-e164 rewrites a phone of 7+ digits in E.164", () => {
    expect(
      applyRules("contact", { phone: "(555) 123-4567" }, only("phone-e164")),
    ).toEqual({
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
      expect(applyRules("contact", { phone }, only("phone-e164"))).toEqual({
        record: { phone },
        applied: [],
      });
    }
  });

  it("company-from-email takes the company from the email's domain when there is none", () => {
    const { record, applied } = applyRules(
      "contact",
      { email: "jane@acme-supply.co.uk", company: "" },
      only("company-from-email"),
    );
    expect(record.company).toBe("Acme Supply");
    expect(applied).toEqual([
      {
        rule: "company-from-email",
        field: "company",
        from: "",
        to: "Acme Supply",
      },
    ]);
  });

  it("company-from-email keeps a company that is there, and skips free mail", () => {
    expect(
      applyRules(
        "contact",
        { email: "jane@acme.com", company: "Fieldstone" },
        only("company-from-email"),
      ).applied,
    ).toEqual([]);
    expect(
      applyRules(
        "contact",
        { email: "jane@gmail.com" },
        only("company-from-email"),
      ).applied,
    ).toEqual([]);
  });

  it.each([
    ["route-finance", "Pay the Acme invoice", "finance"],
    ["route-support", "Customer complaint about a late delivery", "support"],
    ["route-operations", "The printer on floor 2 is jammed", "operations"],
  ])("%s routes on the title", (id, title, team) => {
    expect(applyRules("request", { title }, only(id))).toEqual({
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
      company: "North Wind",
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
        to: "North Wind",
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
