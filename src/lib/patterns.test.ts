import { describe, expect, it } from "vitest";
import { backtracks } from "./patterns";

describe("backtracks", () => {
  it.each([
    "(a+)+$",
    "^(a*)*$",
    "(\\w+\\s?)+$",
    "^(?:a+)+$",
    "^(a+){2,}$",
    // Alternation inside a quantified group: minutes on 30 characters before.
    "(a|a)*$",
    "(a|aa)+$",
    // The same shapes one group deeper.
    "((a)|(a))*$",
    "((a+))+$",
    "(x(a|b)y)*",
    // A parenthesis inside a character class closes no group.
    "([)a]+)+$",
    "([)]|a+)+$",
    "(\\w+\\s?[)]?)+$",
    "([)a]*)*$",
    "([(]a+)+$",
  ])("refuses %s", (pattern) => {
    expect(backtracks(pattern)).toBe(true);
  });

  it.each([
    "\\bclaims?\\b",
    "\\b(invoices?|payments?|pay|refunds?|reimburse\\w*|billing)\\b",
    "(ab)+",
    "\\(a|b\\)+",
    "^\\d{3}-\\d{4}$",
    "(a|b)",
    "[(|)]+",
    "([a|b])+",
    "\\[(a)+\\]",
  ])("passes %s", (pattern) => {
    expect(backtracks(pattern)).toBe(false);
  });
});
