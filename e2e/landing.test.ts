import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

describe("GET / (production build)", () => {
  it("serves the landing page inside the shared layout", async () => {
    const response = await fetch(BASE_URL);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>WorkBot</title>");
    expect(html).toContain('<nav aria-label="Main">');
    expect(html).toContain("The work between your teams, on autopilot.");
  });

  it("ends the page content with hello world", async () => {
    const html = await (await fetch(BASE_URL)).text();
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    const lastSection = main.slice(main.lastIndexOf("<section"));

    expect(lastSection).toContain("Hello world");
  });
});
