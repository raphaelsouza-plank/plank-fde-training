import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WorkRequest } from "@/lib/request-model";

import { Overview } from "./overview";

function requests(count: number): WorkRequest[] {
  return Array.from({ length: count }, (_, i) => ({
    id: crypto.randomUUID(),
    title: `Request ${i + 1}`,
    details: "",
    team: "engineering",
    priority: "medium",
    status: "open",
    createdAt: new Date("2026-12-08T12:00:00Z"),
  }));
}

/** The label and count of each status card, in order. */
function cards(html: string) {
  return [
    ...html.matchAll(
      /data-status="([a-z_]+)".*?data-slot="card-description"[^>]*>([^<]+)<.*?data-slot="card-title"[^>]*>(\d+)</g,
    ),
  ].map(([, status, label, count]) => ({
    status,
    label,
    count: Number(count),
  }));
}

/** Titles of the rows in the latest-requests table. */
function rows(html: string) {
  return [...html.matchAll(/<td[^>]*font-medium[^>]*><a[^>]*>([^<]+)</g)].map(
    (m) => m[1],
  );
}

describe("Overview", () => {
  it("shows one card for each status with its count", () => {
    const html = renderToStaticMarkup(
      <Overview
        canFile
        counts={{ open: 4, in_progress: 2, done: 7 }}
        latest={requests(1)}
      />,
    );

    expect(cards(html)).toEqual([
      { status: "open", label: "Open", count: 4 },
      { status: "in_progress", label: "In progress", count: 2 },
      { status: "done", label: "Done", count: 7 },
    ]);
  });

  it("shows a card for a status with no requests, as 0", () => {
    const html = renderToStaticMarkup(
      <Overview
        canFile
        counts={{ open: 0, in_progress: 0, done: 0 }}
        latest={[]}
      />,
    );

    expect(cards(html).map((card) => card.count)).toEqual([0, 0, 0]);
  });

  it("shows the 5 latest requests, in the order given", () => {
    const html = renderToStaticMarkup(
      <Overview
        canFile
        counts={{ open: 7, in_progress: 0, done: 0 }}
        latest={requests(7)}
      />,
    );

    expect(rows(html)).toEqual([
      "Request 1",
      "Request 2",
      "Request 3",
      "Request 4",
      "Request 5",
    ]);
  });

  it("shows every request when there are fewer than 5", () => {
    const html = renderToStaticMarkup(
      <Overview
        canFile
        counts={{ open: 2, in_progress: 0, done: 0 }}
        latest={requests(2)}
      />,
    );

    expect(rows(html)).toEqual(["Request 1", "Request 2"]);
  });

  it("shows the empty state when there are no requests", () => {
    const html = renderToStaticMarkup(
      <Overview
        canFile
        counts={{ open: 0, in_progress: 0, done: 0 }}
        latest={[]}
      />,
    );

    expect(html).toContain("No requests yet");
    expect(html).not.toContain('data-slot="table"');
  });

  it("links to the full list", () => {
    const html = renderToStaticMarkup(
      <Overview
        canFile
        counts={{ open: 0, in_progress: 0, done: 0 }}
        latest={[]}
      />,
    );

    expect(html).toMatch(/<a[^>]*href="\/requests"[^>]*>View all<\/a>/);
  });
});
