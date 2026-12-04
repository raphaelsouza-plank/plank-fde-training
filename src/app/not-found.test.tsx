import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import NotFound, { metadata } from "./not-found";

describe("NotFound (404 page)", () => {
  const html = renderToStaticMarkup(<NotFound />);

  it("says the page was not found in a single h1", () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(">Page not found</h1>");
    expect(html).toContain(">404</p>");
  });

  it("links back home", () => {
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>.*Back to home<\/a>/);
  });

  it("titles the page so the layout template reads 'Page not found · WorkBot'", () => {
    expect(metadata.title).toBe("Page not found");
  });
});
