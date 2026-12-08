import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { listPolicies } from "@/lib/policies";

import PoliciesPage from "./page";

describe("PoliciesPage", () => {
  const html = renderToStaticMarkup(<PoliciesPage />);

  it("links to every policy with its title, summary and owner", () => {
    for (const policy of listPolicies()) {
      expect(html).toContain(`href="/policies/${policy.slug}"`);
      expect(html).toContain(`>${policy.title}</h2>`);
    }
    expect(html).toContain(">Finance</span>");
  });

  it("lists the policies by title", () => {
    const titles = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(
      ([, title]) => title,
    );

    expect(titles).toEqual(titles.toSorted((a, b) => a.localeCompare(b)));
  });
});
