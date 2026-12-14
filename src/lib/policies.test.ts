import { describe, expect, it } from "vitest";

import {
  getPolicy,
  listPolicies,
  parsePolicy,
  parsePolicies,
  searchPolicies,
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

describe("the company policies in content/knowledge/policies", () => {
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

describe("searchPolicies", () => {
  const policy = (slug: string, title: string, body: string) =>
    parsePolicy(
      slug,
      `---\ntitle: ${title}\nsummary: S.\nowner: finance\nupdated: 2026-11-02\n---\n\n${body}\n`,
    );
  const travel = policy(
    "travel",
    "Travel",
    "## Booking\n\nHotels are covered up to $200 a night.\nTrains are standard class.\nHotel loyalty points are yours.",
  );
  const expenses = policy(
    "expenses",
    "Expenses",
    "Meals on travel days are covered.\nHotels booked for travel count as travel.\nKeep receipts.",
  );
  const timeOff = policy("time-off", "Time Off", "Take 25 days a year.");

  it("returns the policies that mention the question's words, with the lines that matched", () => {
    const matches = searchPolicies("Are hotels covered?", [
      travel,
      expenses,
      timeOff,
    ]);

    expect(matches.map((match) => match.slug)).toEqual(["expenses", "travel"]);
    expect(matches[1]!.lines).toEqual([
      "Hotels are covered up to $200 a night.",
    ]);
    expect(matches[0]!.lines).toEqual([
      "Meals on travel days are covered.",
      "Hotels booked for travel count as travel.",
    ]);
  });

  it("counts each matching line once, and each question word in the title three times", () => {
    const [first, second] = searchPolicies("travel hotels", [travel, expenses]);

    // Travel: 1 line ("Hotels are covered…") + "travel" in its title × 3 = 4.
    expect(first).toMatchObject({ slug: "travel", score: 4 });
    // Expenses: 2 lines, though "travel" appears three times in them.
    expect(second).toMatchObject({ slug: "expenses", score: 2 });
  });

  it("matches whole words, ignoring case and punctuation", () => {
    expect(searchPolicies("HOTEL?", [travel])[0]!.lines).toEqual([
      "Hotel loyalty points are yours.",
    ]);
    expect(searchPolicies("200", [travel])[0]!.score).toBe(1);
  });

  it("orders ties by title, and finds nothing for common words or no match", () => {
    expect(
      searchPolicies("covered", [travel, expenses]).map((m) => m.slug),
    ).toEqual(["expenses", "travel"]);
    expect(searchPolicies("what are the", [travel, expenses])).toEqual([]);
    expect(searchPolicies("parking", [travel, expenses, timeOff])).toEqual([]);
  });

  it("searches the real policies by default", () => {
    expect(searchPolicies("hotel night")[0]!.slug).toBe("travel");
  });
});
