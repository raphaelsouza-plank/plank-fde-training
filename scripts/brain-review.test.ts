// The brain's review report (scripts/brain-review.mjs): which notes in the index are 90
// or more days past their Reviewed date. It reports rather than fails, so CI never breaks
// on the calendar alone.

import { execFileSync } from "node:child_process";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { due } from "./brain-review.mjs";

const index = `| Note | What it covers | Reviewed |
| ---- | -------------- | -------- |
| [Recent](recent.md)           | Reviewed last month  | 2026-12-01 |
| [Ninety](style/ninety.md)     | Exactly 90 days ago  | 2026-09-19 |
| [Oldest](product/oldest.md)   | The oldest review    | 2026-08-01 |
`;

describe("due", () => {
  it("lists notes 90 or more days past their Reviewed date, oldest first", () => {
    expect(due(index, "2026-12-18")).toEqual([
      { note: "product/oldest.md", days: 139 },
      { note: "style/ninety.md", days: 90 },
    ]);
    expect(() => due("| [A](a.md) | x | 2026-13-01 |", "2026-12-18")).toThrow(
      /a\.md/,
    );
  });

  it("lists nothing when every note was reviewed within 90 days", () => {
    expect(due(index, "2026-08-02")).toEqual([]);
  });

  it("throws on a Reviewed date that isn't a day at all", () => {
    expect(() => due("| [B](b.md) | x | soon |", "2026-12-18")).toThrow(
      /b\.md/,
    );
  });
});

describe("run as a script", () => {
  it("prints the due notes or that none is due, and exits 0", () => {
    const script = path.join(import.meta.dirname, "brain-review.mjs");
    // execFileSync throws on a non-zero exit, so returning at all means it exited 0.
    const output = execFileSync(process.execPath, [script], {
      encoding: "utf8",
    });
    expect(output).toMatch(
      /^(No note is due for review\.|(\d+ days: brain\/\S+\.md\n?)+)\n?$/,
    );
  });
});
