import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import Home from "./page";

const html = renderToStaticMarkup(<Home />);

describe("Home (landing page)", () => {
  it("introduces WorkBot in a single h1", () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain("The work between your teams, on autopilot.");
  });

  it("has buttons for the settings and health check pages", () => {
    expect(html).toMatch(/<a[^>]*href="\/settings"[^>]*>.*?Settings<\/a>/);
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
