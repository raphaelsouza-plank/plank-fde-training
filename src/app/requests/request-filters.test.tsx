import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RequestFilters } from "./request-filters";

/** The `<nav>` for one filter, so assertions about one row ignore the other. */
function row(html: string, name: "team" | "status") {
  return html.match(
    new RegExp(`<nav aria-label="Filter by ${name}".*?</nav>`),
  )?.[0];
}

describe("RequestFilters", () => {
  it("shows a row of links per filter, each starting with All", () => {
    const html = renderToStaticMarkup(<RequestFilters filters={{}} />);

    expect(row(html, "team")).toMatch(
      /href="\/requests"[^>]*>All<.*href="\/requests\?team=engineering"[^>]*>Engineering<.*href="\/requests\?team=design"[^>]*>Design<.*href="\/requests\?team=product"[^>]*>Product<.*href="\/requests\?team=operations"[^>]*>Operations</,
    );
    expect(row(html, "status")).toMatch(
      /href="\/requests"[^>]*>All<.*href="\/requests\?status=open"[^>]*>Open<.*href="\/requests\?status=in_progress"[^>]*>In progress<.*href="\/requests\?status=done"[^>]*>Done</,
    );
  });

  it("marks All as current in both rows when nothing is filtered", () => {
    const html = renderToStaticMarkup(<RequestFilters filters={{}} />);

    expect(html.match(/aria-current="page"/g)).toHaveLength(2);
    expect(row(html, "team")).toMatch(/aria-current="page"[^>]*>All</);
    expect(row(html, "status")).toMatch(/aria-current="page"[^>]*>All</);
  });

  it("marks the chosen values as current and keeps the other filter in each link", () => {
    const html = renderToStaticMarkup(
      <RequestFilters filters={{ team: "design", status: "done" }} />,
    );
    const team = row(html, "team");
    const status = row(html, "status");

    expect(team).toMatch(/aria-current="page"[^>]*>Design</);
    expect(status).toMatch(/aria-current="page"[^>]*>Done</);
    // Changing the team keeps the status, and the other way round.
    expect(team).toContain('href="/requests?status=done"');
    expect(team).toContain('href="/requests?team=product&amp;status=done"');
    expect(status).toContain('href="/requests?team=design"');
    expect(status).toContain('href="/requests?team=design&amp;status=open"');
  });
});
