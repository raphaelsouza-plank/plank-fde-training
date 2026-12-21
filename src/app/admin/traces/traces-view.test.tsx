import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type TraceSummary } from "@/lib/tracing";

import { dollars, milliseconds, shortTenant, TracesView } from "./traces-view";

const VISITOR = "3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b";

const SUMMARY: TraceSummary = {
  calls: 2,
  errors: 1,
  dollars: 0.000215,
  cached: 800,
  p50: 250,
  p95: 385,
  byTenant: [{ tenant: VISITOR, calls: 2, dollars: 0.000215 }],
  byPrompt: [
    { prompt: "chat-v1", calls: 2, dollars: 0.000215, p50: 250, p95: 385 },
  ],
  latest: [
    {
      time: new Date("2026-12-16T12:00:00Z"),
      tenant: VISITOR,
      name: "chat",
      prompt: "chat-v1",
      model: "claude-haiku-5-5",
      input: 1_000,
      output: 100,
      cached: 800,
      dollars: 0.000215,
      ms: 412,
      ok: true,
      error: null,
    },
    {
      time: new Date("2026-12-16T11:59:00Z"),
      tenant: VISITOR,
      name: "chat",
      prompt: "chat-v1",
      model: "claude-haiku-5-5",
      input: 0,
      output: 0,
      cached: 0,
      dollars: 0,
      ms: 90,
      ok: false,
      error: "overloaded",
    },
  ],
};

describe("TracesView", () => {
  it("shows each call under the visitor's first 8 characters, with its tokens, dollars and time", () => {
    const html = renderToStaticMarkup(<TracesView summary={SUMMARY} />);

    expect(html).toContain(">3f2b8c1e<");
    expect(html).not.toContain(VISITOR);
    expect(html).toContain(">1000<");
    expect(html).toContain(">100<");
    expect(html).toContain(">800<");
    expect(html).toContain(">$0.000215<");
    expect(html).toContain(">412 ms<");
    expect(html).toContain('title="overloaded"');
  });

  it("shows the totals, the latency percentiles and the spend by prompt version", () => {
    const html = renderToStaticMarkup(<TracesView summary={SUMMARY} />);

    for (const label of ["Calls", "Errors", "Dollars", "Cached tokens"]) {
      expect(html).toContain(`>${label}</dt>`);
    }
    expect(html).toContain(">250 ms<");
    expect(html).toContain(">385 ms<");
    expect(html).toContain(">chat-v1<");
  });

  it("says when there are no calls, and shows a failed call's error as text", () => {
    const empty: TraceSummary = {
      ...SUMMARY,
      calls: 0,
      errors: 0,
      dollars: 0,
      cached: 0,
      p50: null,
      p95: null,
      byTenant: [],
      byPrompt: [],
      latest: [],
    };
    const emptyHtml = renderToStaticMarkup(<TracesView summary={empty} />);

    expect(emptyHtml.split("No calls in the last 24 hours.")).toHaveLength(4);
    expect(emptyHtml).not.toContain("<table");

    const html = renderToStaticMarkup(<TracesView summary={SUMMARY} />);

    expect(html).toContain(">overloaded<");
    expect(html).not.toContain("No calls in the last 24 hours.");
  });
});

/** Every React key in an element tree, as the page's data sends them to the browser. */
function keysOf(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(keysOf);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return [
    ...(node.key === null ? [] : [node.key]),
    ...keysOf(node.props.children),
  ];
}

describe("the page's data", () => {
  it("never carries a visitor's whole id, not even as a React key", () => {
    const keys = keysOf(TracesView({ summary: SUMMARY }));

    expect(keys.length).toBeGreaterThan(0);
    expect(keys.some((key) => key.includes(VISITOR))).toBe(false);
  });
});

describe("formatting", () => {
  it("cuts a tenant to 8 characters and leaves shorter ones whole", () => {
    expect(shortTenant(VISITOR)).toBe("3f2b8c1e");
    expect(shortTenant("api")).toBe("api");
  });

  it("writes small dollars to the millionth and latency with a dash when unknown", () => {
    expect(dollars(0.000215)).toBe("$0.000215");
    expect(dollars(12.5)).toBe("$12.50");
    expect(milliseconds(null)).toBe("—");
  });
});
