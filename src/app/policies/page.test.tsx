import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { POLICY_OWNER_LABELS, listPolicies } from "@/lib/policies";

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

  it("shows each policy's owner at every width", () => {
    const links = html.split("<a ").slice(1);
    const policies = listPolicies();
    expect(links).toHaveLength(policies.length);

    for (const policy of policies) {
      const link = links.find((a) =>
        a.includes(`href="/policies/${policy.slug}"`),
      );
      const owner = POLICY_OWNER_LABELS[policy.owner];
      expect(link).toContain(`>${policy.title}</h2>`);
      expect(link).toContain(policy.summary);
      const label = link?.match(
        new RegExp(`<span class="([^"]*)">${owner}</span>`),
      );
      expect(label, `${policy.slug} shows ${owner}`).not.toBeNull();
      expect(label?.[1]).not.toMatch(/(^|\s)hidden(\s|$)/);
      expect(link).not.toMatch(/class="hidden/);
    }
  });

  it("lists the policies by title", () => {
    const titles = [...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map(
      ([, title]) => title,
    );

    expect(titles).toEqual(titles.toSorted((a, b) => a.localeCompare(b)));
  });
});
