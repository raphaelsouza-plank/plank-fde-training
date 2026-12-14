import { describe, expect, it } from "vitest";

import {
  OWNERS,
  parseDocument,
  parseSection,
  readKnowledge,
  readSection,
  SECTIONS,
  SLUG_PATTERN,
} from "./knowledge";
import { listPolicies, readPolicies } from "./policies";

const VALID = `---
title: Booking Meeting Rooms
owner: operations
updated: "2026-12-14"
---

## Booking a meeting room in the calendar

Book it in the calendar, for at most 2 hours.
`;

describe("parseDocument", () => {
  it("reads the front matter, the section, the slug and the body, without a summary", () => {
    expect(parseDocument("manuals", "booking-meeting-rooms", VALID)).toEqual({
      title: "Booking Meeting Rooms",
      owner: "operations",
      updated: "2026-12-14",
      section: "manuals",
      slug: "booking-meeting-rooms",
      body: "## Booking a meeting room in the calendar\n\nBook it in the calendar, for at most 2 hours.",
    });
  });

  it("takes it as an owner, for the IT section", () => {
    expect(OWNERS).toContain("it");
    expect(
      parseDocument("it", "vpn", VALID.replace("operations", "it")).owner,
    ).toBe("it");
  });

  it("rejects a file in a section without a ## heading, naming it", () => {
    expect(() =>
      parseSection("faq", [
        {
          name: "payday.md",
          source: VALID.replace(
            "## Booking a meeting room in the calendar\n\n",
            "",
          ),
        },
      ]),
    ).toThrow(
      'Document "faq/payday" is invalid: body needs at least one ## heading.',
    );
  });

  it("rejects unknown front matter and a missing owner", () => {
    expect(() =>
      parseDocument(
        "faq",
        "payday",
        VALID.replace("owner:", "author: me\nowner:"),
      ),
    ).toThrow(/Unrecognized key.*author/);
    expect(() =>
      parseDocument("faq", "payday", VALID.replace("owner: operations\n", "")),
    ).toThrow("owner");
  });

  it("skips CLAUDE.md and sorts a section by title", () => {
    const documents = parseSection("manuals", [
      { name: "CLAUDE.md", source: "# Notes" },
      { name: "z.md", source: VALID.replace("Booking Meeting Rooms", "Z") },
      { name: "a.md", source: VALID.replace("Booking Meeting Rooms", "A") },
    ]);
    expect(documents.map((document) => document.slug)).toEqual(["a", "z"]);
  });
});

/** `##` headings that don't say what they are about, which search can't use. */
const VAGUE_HEADINGS = new Set([
  "purpose",
  "overview",
  "introduction",
  "summary",
  "questions",
  "limits",
  "steps",
  "details",
  "breaches",
  "notes",
]);

describe("the knowledge base in content/knowledge", () => {
  const documents = readKnowledge();

  it("holds 52 documents in 5 sections: policies, manuals, it, faq and people", () => {
    expect(SECTIONS).toEqual(["policies", "manuals", "it", "faq", "people"]);
    expect(documents).toHaveLength(52);
    for (const section of SECTIONS) {
      expect(readSection(section).length).toBeGreaterThan(0);
    }
  });

  it("gives every document a title, an owner, an updated date and a ## heading", () => {
    for (const document of documents) {
      expect(document.title).toBeTruthy();
      expect(OWNERS).toContain(document.owner);
      expect(document.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(document.body).toMatch(/^## \S/m);
      expect(document.slug).toMatch(SLUG_PATTERN);
    }
  });

  it("keeps titles unique within each section", () => {
    for (const section of SECTIONS) {
      const titles = readSection(section).map((document) => document.title);
      expect(new Set(titles).size).toBe(titles.length);
    }
  });

  it("names every ## heading so it stands on its own", () => {
    const vague = documents.flatMap((document) =>
      [...document.body.matchAll(/^## (.+)$/gm)]
        .map(([, heading]) => heading!.trim())
        .filter((heading) => VAGUE_HEADINGS.has(heading.toLowerCase()))
        .map((heading) => `${document.section}/${document.slug}: ${heading}`),
    );
    expect(vague).toEqual([]);
  });

  it("only links to policies that exist", () => {
    const slugs = new Set(readSection("policies").map((policy) => policy.slug));
    for (const document of documents) {
      for (const [, target] of document.body.matchAll(
        /\]\(\/policies\/([^)#]+)\)/g,
      )) {
        expect(slugs, `${document.section}/${document.slug}`).toContain(target);
      }
    }
  });
});

describe("the policies view", () => {
  it("is the policies section: the same 9 policies, each with its summary", () => {
    const section = readSection("policies");
    const policies = readPolicies();

    expect(policies).toHaveLength(9);
    expect(policies.map((policy) => policy.slug)).toEqual(
      section.map((document) => document.slug),
    );
    for (const policy of listPolicies()) expect(policy.summary).toBeTruthy();
  });
});
