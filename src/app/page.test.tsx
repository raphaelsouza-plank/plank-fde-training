import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import Home from "./page";

const html = renderToStaticMarkup(<Home />);

describe("Home (landing page)", () => {
  it("introduces WorkBot in a single h1", () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain("The work between your teams, on autopilot.");
  });

  it("explains what WorkBot is for in one paragraph", () => {
    const intro = html.slice(html.indexOf("</h1>"), html.indexOf("<a "));

    expect(intro.match(/<p\b/g)).toHaveLength(1);
    expect(intro).toContain("WorkBot is for the work that falls between teams");
  });

  it("has a button to the chat", () => {
    expect(html).toMatch(/<a[^>]*href="\/chat"[^>]*>.*?Chat<\/a>/);
  });

  it("has buttons for the settings and health check pages", () => {
    expect(html).toMatch(
      /<a[^>]*href="\/admin\/settings"[^>]*>.*?Settings<\/a>/,
    );
    expect(html).toMatch(
      /<a[^>]*href="\/api\/health"[^>]*>.*?Health check<\/a>/,
    );
  });

  it("ends with hello world", () => {
    const sections = html.split("<section").slice(1);
    const last = sections.at(-1) ?? "";

    expect(sections).toHaveLength(2);
    expect(last).toContain("Hello world");
    expect(html.indexOf("Hello world")).toBeGreaterThan(
      html.indexOf("Health check"),
    );
  });
});
