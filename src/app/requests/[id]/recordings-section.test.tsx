import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { type ListedRecording } from "@/lib/recordings";
import { formatSpan } from "@/lib/video";

import { RecordingsSection } from "./recordings-section";

// The Server Actions are tested in actions.test.ts; RecordingQuestion only imports them.
vi.mock("./actions", () => ({
  attachRecording: vi.fn(),
  askAboutRecording: vi.fn(),
}));

function recording(overrides: Partial<ListedRecording>): ListedRecording {
  return {
    id: "7d8f2c1a-0000-4000-8000-000000000001",
    requestId: "7d8f2c1a-0000-4000-8000-000000000002",
    name: "walk.mp4",
    seconds: 12,
    summary: [],
    createdAt: new Date("2026-12-16T13:40:00Z"),
    ...overrides,
  };
}

describe("RecordingsSection", () => {
  it("says the length is unknown, and how much was read of a long recording", () => {
    const unknown = renderToStaticMarkup(
      <RecordingsSection recordings={[recording({ seconds: null })]} />,
    );
    expect(unknown).toContain("Length unknown");
    expect(unknown).not.toContain("WorkBot read only the first");

    const long = renderToStaticMarkup(
      <RecordingsSection recordings={[recording({ seconds: 200 })]} />,
    );
    expect(long).toContain("3:20");
    expect(long).toContain("WorkBot read only the first 2:40");
    expect(long).not.toContain("Length unknown");
  });

  it("says neither for a recording shorter than the read limit", () => {
    const html = renderToStaticMarkup(
      <RecordingsSection recordings={[recording({ seconds: 12 })]} />,
    );
    expect(html).toContain("walk.mp4");
    expect(html).toContain("0:12");
    expect(html).toContain("December 16, 2026 at 1:40 PM UTC");
    expect(html).not.toContain("Length unknown");
    expect(html).not.toContain("WorkBot read only the first");
  });

  it("lists each summary span as a formatSpan line in the Timeline", () => {
    const summary = [
      { from: 0, to: 4, text: "A printer error on screen" },
      { from: 4, to: 10, text: "The paper tray opened" },
    ];
    const html = renderToStaticMarkup(
      <RecordingsSection recordings={[recording({ summary })]} />,
    );

    const timeline = html.match(/<ol aria-label="Timeline"[^>]*>(.*?)<\/ol>/);
    expect(timeline).not.toBeNull();
    const lines = [...timeline![1]!.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map(
      (match) => match[1],
    );
    expect(lines).toEqual(
      summary.map((span) =>
        formatSpan(span).replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
      ),
    );
  });

  it("shows nothing for a request with no recordings", () => {
    expect(renderToStaticMarkup(<RecordingsSection recordings={[]} />)).toBe(
      "",
    );
  });
});
