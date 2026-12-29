import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { WorkRequest } from "@/lib/request-model";

import { RequestsEmpty, RequestsTable } from "./requests-table";

function request(overrides: Partial<WorkRequest>): WorkRequest {
  return {
    id: crypto.randomUUID(),
    title: "Fix the login page",
    details: "",
    team: "engineering",
    priority: "medium",
    status: "open",
    createdAt: new Date("2026-12-07T15:00:00Z"),
    ...overrides,
  };
}

function badge(variant: string, text: string) {
  return new RegExp(
    `data-slot="badge" data-variant="${variant}"[^>]*>${text}<`,
  );
}

describe("RequestsTable", () => {
  const html = renderToStaticMarkup(
    <RequestsTable
      requests={[
        request({
          title: "Ship the release",
          team: "operations",
          priority: "urgent",
          status: "in_progress",
        }),
        request({
          title: "Update the logo",
          team: "design",
          priority: "low",
          status: "done",
        }),
        request({ title: "Fix the login page" }),
      ]}
    />,
  );

  it("is a table with a header row of the columns", () => {
    expect(html).toContain('data-slot="table"');
    for (const column of ["Title", "Team", "Priority", "Status", "Created"]) {
      expect(html).toMatch(new RegExp(`<th[^>]*>${column}</th>`));
    }
  });

  it("shows one row per request, in the order given", () => {
    const titles = [
      ...html.matchAll(/<td[^>]*font-medium[^>]*><a[^>]*>([^<]+)</g),
    ].map((match) => match[1]);

    expect(titles).toEqual([
      "Ship the release",
      "Update the logo",
      "Fix the login page",
    ]);
  });

  it("links each title to its request's page", () => {
    const links = [
      ...html.matchAll(/<a[^>]*href="\/requests\/([^"]+)"[^>]*>([^<]+)<\/a>/g),
    ].map(([, id, title]) => ({ id, title }));

    expect(links.map((link) => link.title)).toEqual([
      "Ship the release",
      "Update the logo",
      "Fix the login page",
    ]);
    for (const { id } of links) expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("shows the team's label", () => {
    expect(html).toContain(">Operations</td>");
    expect(html).toContain(">Design</td>");
  });

  it("shows the priority as a badge, louder for more urgent work", () => {
    expect(html).toMatch(badge("destructive", "Urgent"));
    expect(html).toMatch(badge("secondary", "Medium"));
    expect(html).toMatch(badge("outline", "Low"));
  });

  it("shows the status as a badge", () => {
    expect(html).toMatch(badge("default", "Open"));
    expect(html).toMatch(badge("secondary", "In progress"));
    expect(html).toMatch(badge("outline", "Done"));
  });

  it("shows when each request was created", () => {
    expect(html).toContain(
      '<time dateTime="2026-12-07T15:00:00.000Z">Dec 7, 2026</time>',
    );
  });
});

describe("RequestsEmpty", () => {
  const html = renderToStaticMarkup(<RequestsEmpty canFile />);

  it("says there are no requests yet", () => {
    expect(html).toContain(">No requests yet</h2>");
  });

  it("links to the form", () => {
    expect(html).toMatch(
      /<a[^>]*href="\/requests\/new"[^>]*>.*Create the first request<\/a>/,
    );
  });

  it("offers no form to a role that can't file", () => {
    const viewer = renderToStaticMarkup(<RequestsEmpty canFile={false} />);
    expect(viewer).toContain(">No requests yet</h2>");
    expect(viewer).not.toContain("/requests/new");
  });
});
