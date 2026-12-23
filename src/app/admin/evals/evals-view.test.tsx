import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { Run } from "@/lib/eval-gate";

import { EMPTY, EvalsView, type EvalsData } from "./evals-view";
import { Sparkline } from "./sparkline";

const run = (over: Partial<Run>): Run => ({
  at: "2026-12-23T10:00:00.000Z",
  commit: "0123456789abcdef0123456789abcdef01234567",
  task: "chat",
  subset: "smoke",
  label: "workbot/system@1",
  model: "claude-haiku-5-5",
  cases: 10,
  n: 20,
  mean: 0.94,
  sd: 0.18,
  failed: 0,
  hard: 0,
  ...over,
});

const DATA: EvalsData = {
  runs: {
    value: [
      run({ mean: 0.94 }),
      run({ at: "2026-12-23T11:00:00.000Z", mean: 0.62, hard: 3 }),
      run({ task: "triage", label: "claude-haiku-5-5", subset: "full" }),
    ],
  },
  failovers: {
    value: [
      {
        time: new Date("2026-12-23T09:30:00Z"),
        tenant: "3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b",
        name: "chat",
        from: "claude-sonnet-5-5",
        to: "claude-haiku-5-5",
        error: "Overloaded",
      },
    ],
  },
  comparison: {
    value: {
      header: ["Framework", "Cost a run"],
      rows: [
        ["LangGraph.js", "$0.0035"],
        ["Claude Agent SDK", "$0.0017"],
      ],
    },
  },
  fleet: {
    value: {
      at: "2026-12-23T12:00:00.000Z",
      tasks: 2,
      merged: 1,
      person: 1,
      failed: 0,
      closed: 0,
      mergesPerHour: 0.5,
      mergeMinutes: 120,
      reverts: 0,
      reverted: [],
      briefToMerge: { median: 95, p90: 95, merges: 1 },
    },
  },
};

describe("EvalsView", () => {
  it("shows every recorded run per task, newest first, with its margin, hard failures and a sparkline", () => {
    const html = renderToStaticMarkup(<EvalsView data={DATA} />);
    expect(html).toContain('aria-label="chat runs"');
    expect(html).toContain('aria-label="triage runs"');
    // Newest first: the 0.62 run before the 0.94 one.
    expect(html.indexOf(">0.62<")).toBeLessThan(html.indexOf(">0.94<"));
    expect(html).toContain("± 0.11");
    expect(html).toContain(">0123456<");
    expect(html).toContain(
      'aria-label="chat, smoke: the last 2 means, from 0.94 to 0.62"',
    );
    // The triage task has one full run: no line to draw.
    expect(html).not.toContain('aria-label="triage, full');
  });

  it("shows the day's fallbacks, the framework comparison and the fleet's numbers", () => {
    const html = renderToStaticMarkup(<EvalsView data={DATA} />);
    expect(html).toContain(">claude-sonnet-5-5<");
    expect(html).toContain(">Overloaded<");
    // A visitor shows as the first 8 characters of their id.
    expect(html).toContain(">3f2b8c1e<");
    expect(html).not.toContain("9a4d-4e6f");
    expect(html).toContain(">Claude Agent SDK<");
    expect(html).toContain(">$0.0017<");
    expect(html).toContain(">Waiting for a person<");
    expect(html).toContain(">1h 35m<");
    expect(html).toContain(">0.5<");
  });

  it("says when a section has nothing yet, and shows a file's error instead of hiding it", () => {
    const empty = renderToStaticMarkup(
      <EvalsView
        data={{
          runs: { value: [] },
          failovers: { value: [] },
          comparison: { value: null },
          fleet: { value: null },
        }}
      />,
    );
    for (const text of Object.values(EMPTY)) {
      expect(empty).toContain(text.replaceAll("'", "&#x27;"));
    }
    const broken = renderToStaticMarkup(
      <EvalsView
        data={{
          ...DATA,
          runs: {
            error: "content/eval/scoreboard.jsonl line 3 isn't JSON.",
          },
        }}
      />,
    );
    expect(broken).toContain('role="alert"');
    expect(broken).toContain("scoreboard.jsonl line 3 isn&#x27;t JSON.");
  });
});

describe("Sparkline", () => {
  it("draws the last 20 means on a 0 to 1 scale, and nothing to compare under 2", () => {
    const means = Array.from({ length: 25 }, (_, i) => i / 24);
    const html = renderToStaticMarkup(<Sparkline means={means} label="chat" />);
    expect(html).toContain("the last 20 means, from 0.21 to 1.00");
    expect(html.match(/,/g)?.length).toBeGreaterThanOrEqual(20);
    expect(
      renderToStaticMarkup(<Sparkline means={[0.9]} label="x" />),
    ).toContain("One run so far");
    expect(renderToStaticMarkup(<Sparkline means={[]} label="x" />)).toContain(
      "No runs yet",
    );
  });
});
