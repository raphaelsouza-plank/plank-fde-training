import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SiteHeader } from "./site-header";

describe("SiteHeader", () => {
  const html = renderToStaticMarkup(<SiteHeader />);

  it("links the WorkBot mark home", () => {
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>.*WorkBot<\/a>/);
  });

  it("links to requests, then settings, from the main navigation", () => {
    expect(html).toMatch(
      /<nav aria-label="Main"[^>]*>.*href="\/requests"[^>]*>Requests<\/a>.*href="\/admin\/settings".*<\/nav>/,
    );
  });
});
