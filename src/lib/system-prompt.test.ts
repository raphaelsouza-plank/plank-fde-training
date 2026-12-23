import { describe, expect, it } from "vitest";

import { POLICY_OWNER_LABELS } from "@/lib/policies";
import { SYSTEM_PROMPT } from "@/lib/system-prompt";

const paragraphs = SYSTEM_PROMPT.split("\n\n");

describe("SYSTEM_PROMPT", () => {
  it("is under 200 words", () => {
    const words = SYSTEM_PROMPT.split(/\s+/).filter(Boolean);
    expect(words.length).toBeLessThan(200);
  });

  it("has four parts in order: identity, sources, safety, style", () => {
    expect(paragraphs).toHaveLength(4);
    const [identity, sources, safety, style] = paragraphs;
    expect(identity).toMatch(/^You are WorkBot/);
    expect(identity).toMatch(/employees/);
    expect(sources).toMatch(
      /Fieldstone Supply's documents.*find first, then read the paths that look right with cat/i,
    );
    expect(sources).toMatch(/no document covers a question/);
    expect(safety).toMatch(/limit, amount or deadline/);
    expect(safety).toMatch(/personal details/);
    expect(safety).toMatch(/no approvals, exceptions or commitments/);
    expect(safety).toMatch(/security incidents to Security/);
    expect(safety).toMatch(/HR matters to People/);
    expect(style).toMatch(/^Write briefly/);
  });

  it("asks to name the document used by its path, with policies/travel as the example", () => {
    const sources = paragraphs[1];
    expect(sources).toMatch(
      /name the document used by its path, like policies\/travel\./,
    );
    expect(sources).not.toMatch(/name the document you used/);
  });

  it("names every policy owner team, so WorkBot can point to one", () => {
    for (const team of Object.values(POLICY_OWNER_LABELS)) {
      expect(SYSTEM_PROMPT).toContain(team);
    }
  });
});
