import { describe, expect, it } from "vitest";

import {
  getPolicy,
  listPolicies,
  parsePolicy,
  parsePolicies,
  SLUG_PATTERN,
} from "./policies";

const VALID = `---
title: Expenses
summary: What the company pays for.
owner: finance
updated: 2026-11-02
---

## Purpose

Spend wisely.
`;

describe("parsePolicy", () => {
  it("reads front matter and body, keeping the date as text", () => {
    const policy = parsePolicy("expenses", VALID);

    expect(policy).toEqual({
      slug: "expenses",
      title: "Expenses",
      summary: "What the company pays for.",
      owner: "finance",
      updated: "2026-11-02",
      body: "## Purpose\n\nSpend wisely.",
    });
  });

  it("accepts Windows line endings", () => {
    expect(parsePolicy("expenses", VALID.replaceAll("\n", "\r\n")).title).toBe(
      "Expenses",
    );
  });

  it("rejects a file without front matter", () => {
    expect(() => parsePolicy("expenses", "## Purpose\n")).toThrow(
      'Policy "expenses" must start with front matter',
    );
  });

  it("rejects invalid YAML", () => {
    expect(() =>
      parsePolicy("expenses", "---\ntitle: [unclosed\n---\nBody\n"),
    ).toThrow('Policy "expenses" has invalid YAML front matter.');
  });

  it("names every missing or invalid field", () => {
    const source = "---\ntitle: Expenses\nowner: marketing\n---\nBody\n";

    expect(() => parsePolicy("expenses", source)).toThrow(
      /summary: .*; owner: .*; updated: /,
    );
  });

  it("rejects a date that is not YYYY-MM-DD", () => {
    expect(() =>
      parsePolicy("expenses", VALID.replace("2026-11-02", "Nov 2, 2026")),
    ).toThrow("updated must be a date as YYYY-MM-DD.");
  });

  it("rejects unknown front matter keys", () => {
    expect(() =>
      parsePolicy("expenses", VALID.replace("owner:", "author: me\nowner:")),
    ).toThrow(/Unrecognized key.*author/);
  });

  it("rejects an empty body", () => {
    expect(() =>
      parsePolicy("expenses", VALID.replace(/---\n\n[\s\S]*$/, "---\n\n")),
    ).toThrow("body: body is required.");
  });

  it("rejects a slug that is not kebab-case", () => {
    expect(() => parsePolicy("Remote_Work", VALID)).toThrow(
      "slug: slug must be kebab-case.",
    );
  });
});

describe("parsePolicies", () => {
  it("parses only .md files, sorted by title", () => {
    const policies = parsePolicies([
      { name: "travel.md", source: VALID.replace("Expenses", "Travel") },
      { name: "expenses.md", source: VALID },
      { name: "README.txt", source: "not a policy" },
    ]);

    expect(policies.map((policy) => policy.slug)).toEqual([
      "expenses",
      "travel",
    ]);
  });

  it("skips CLAUDE.md, which holds notes for Claude Code, not a policy", () => {
    const policies = parsePolicies([
      { name: "expenses.md", source: VALID },
      { name: "CLAUDE.md", source: "# Policies\n\nNo front matter here." },
    ]);

    expect(policies.map((policy) => policy.slug)).toEqual(["expenses"]);
  });

  it("throws when any file is invalid", () => {
    expect(() =>
      parsePolicies([
        { name: "expenses.md", source: VALID },
        { name: "broken.md", source: "no front matter" },
      ]),
    ).toThrow('Policy "broken"');
  });
});

describe("the company policies in content/policies", () => {
  const policies = listPolicies();

  it("has at least 8 valid policies, including expenses and travel", () => {
    expect(policies.length).toBeGreaterThanOrEqual(8);
    expect(policies.map((policy) => policy.slug)).toEqual(
      expect.arrayContaining(["expenses", "travel"]),
    );
  });

  it("gives every policy a unique title and a kebab-case slug", () => {
    const titles = policies.map((policy) => policy.title);
    expect(new Set(titles).size).toBe(titles.length);
    for (const { slug } of policies) expect(slug).toMatch(SLUG_PATTERN);
  });

  it("only links to policies that exist", () => {
    const slugs = new Set(policies.map((policy) => policy.slug));
    for (const { slug } of policies) {
      const links = getPolicy(slug)!.body.matchAll(
        /\]\(\/policies\/([^)]+)\)/g,
      );
      for (const [, target] of links) expect(slugs).toContain(target);
    }
  });
});

describe("getPolicy", () => {
  it("returns the full policy for a slug", () => {
    const policy = getPolicy("expenses");

    expect(policy?.title).toBe("Expenses");
    expect(policy?.body).toContain("## How to claim");
  });

  it("returns null for an unknown slug or a path", () => {
    expect(getPolicy("does-not-exist")).toBeNull();
    expect(getPolicy("../package.json")).toBeNull();
  });
});
