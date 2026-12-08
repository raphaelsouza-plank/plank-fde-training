import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");

/** The href of the first <link> whose rel matches, with HTML entities decoded. */
function linkHref(html: string, rel: string, type: string) {
  const tag = html.match(
    new RegExp(`<link rel="${rel}"[^>]*type="${type}"[^>]*>`),
  )?.[0];
  return tag?.match(/href="([^"]*)"/)?.[1].replaceAll("&amp;", "&");
}

describe("app icons (production build)", () => {
  it("links the favicon, SVG icon and Apple touch icon on every page", async () => {
    for (const path of ["/", "/admin/settings", "/missing-page"]) {
      const html = await (await fetch(`${BASE_URL}${path}`)).text();

      expect(linkHref(html, "icon", "image/x-icon")).toMatch(/^\/favicon\.ico/);
      expect(linkHref(html, "icon", "image/svg\\+xml")).toMatch(/^\/icon\.svg/);
      expect(linkHref(html, "apple-touch-icon", "image/png")).toMatch(
        /^\/apple-icon/,
      );
    }
  });

  it.each([
    ["favicon", "icon", "image/x-icon"],
    ["SVG icon", "icon", "image/svg+xml"],
    ["Apple touch icon", "apple-touch-icon", "image/png"],
  ])("serves the %s with the right content type", async (_, rel, type) => {
    const html = await (await fetch(BASE_URL)).text();
    const href = linkHref(html, rel, type.replace("+", "\\+"));
    const response = await fetch(`${BASE_URL}${href}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(type);
  });
});
