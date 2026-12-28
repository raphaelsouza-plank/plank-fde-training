import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/config", () => ({
  config: {
    environment: "preview",
    commit: "abc1234",
    customer: "fieldstone-supply",
  },
}));

import { SiteFooter } from "./site-footer";

describe("SiteFooter", () => {
  const html = renderToStaticMarkup(<SiteFooter />);

  it("links home, settings and the health check from a footer nav", () => {
    const nav = html.slice(html.indexOf('<nav aria-label="Footer">'));

    for (const [href, label] of [
      ["/", "Home"],
      ["/admin/settings", "Settings"],
      ["/api/health", "Health check"],
    ]) {
      expect(nav).toMatch(
        new RegExp(`<a[^>]*href="${href}"[^>]*>${label}</a>`),
      );
    }
  });

  it("shows the commit and environment of the running build", () => {
    expect(html).toContain("Build abc1234 · preview");
  });
});
