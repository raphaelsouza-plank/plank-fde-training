import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PromptsView } from "./prompts-view";

describe("PromptsView", () => {
  it("shows each version with its note, date and share, a new one as no traffic", () => {
    const html = renderToStaticMarkup(
      <PromptsView
        versions={[
          {
            version: 1,
            text: "You are WorkBot.",
            note: "Seeded from the code.",
            share: 100,
            createdAt: new Date("2026-12-16T10:00:00Z"),
          },
          {
            version: 2,
            text: "You are WorkBot, brief.",
            note: "",
            share: 0,
            createdAt: new Date("2026-12-16T11:30:00Z"),
          },
        ]}
      />,
    );
    expect(html).toContain("@1");
    expect(html).toContain("Seeded from the code.");
    expect(html).toContain("Dec 16, 2026, 10:00 AM UTC");
    expect(html).toContain("100%");
    expect(html).toContain("@2");
    expect(html).toContain("No note");
    expect(html).toContain("No traffic");
    expect(html).toContain("You are WorkBot, brief.");
  });
});
