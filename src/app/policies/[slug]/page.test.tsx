import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { listPolicies } from "@/lib/policies";

import PolicyPage, { generateMetadata, generateStaticParams } from "./page";

function props(slug: string) {
  return {
    params: Promise.resolve({ slug }),
    searchParams: Promise.resolve({}),
  };
}

async function render(slug: string) {
  return renderToStaticMarkup(await PolicyPage(props(slug)));
}

describe("PolicyPage", () => {
  it("prerenders one page per policy", () => {
    expect(generateStaticParams()).toEqual(
      listPolicies().map(({ slug }) => ({ slug })),
    );
  });

  it("renders the policy's front matter and Markdown body", async () => {
    const html = await render("expenses");

    expect(html).toContain(">Expenses</h1>");
    expect(html).toContain("<dd>Finance</dd>");
    expect(html).toContain(
      '<time dateTime="2026-12-14">December 14, 2026</time>',
    );
    expect(html).toMatch(/<h2[^>]*>How to claim an expense<\/h2>/);
    expect(html).toMatch(/<table[^>]*>.*<th[^>]*>Item<\/th>/);
    expect(html).toContain('href="/policies"');
  });

  it("links to other policies inside the app", async () => {
    const html = await render("expenses");

    expect(html).toMatch(
      /<a[^>]*href="\/policies\/travel"[^>]*>Travel policy<\/a>/,
    );
    expect(html).not.toContain('target="_blank"');
  });

  it("sets the title, description and canonical link", async () => {
    const metadata = await generateMetadata(props("travel"));

    expect(metadata.title).toBe("Travel policy");
    expect(metadata.description).toMatch(/^When to travel for work/);
    expect(metadata.alternates?.canonical).toBe("/policies/travel");
  });

  it("calls notFound for an unknown slug", async () => {
    await expect(render("does-not-exist")).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
    await expect(generateMetadata(props("does-not-exist"))).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });
});
