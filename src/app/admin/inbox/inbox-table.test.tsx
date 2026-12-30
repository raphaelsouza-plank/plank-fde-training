import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { type InboxItem } from "@/lib/inbox";

import { InboxTable, isRunning, Outbox } from "./inbox-table";

// The buttons' Server Actions aren't called by a static render.
vi.mock("./actions", () => ({ review: vi.fn(), runReminders: vi.fn() }));

const AT = new Date("2026-12-16T15:00:00Z");

function item(overrides: Partial<InboxItem>): InboxItem {
  return {
    id: "5b1f0f7e-0000-4000-8000-000000000001",
    name: "invoice.pdf",
    mediaType: "application/pdf",
    uploadedBy: "admin",
    status: "received",
    kind: null,
    record: null,
    confidence: null,
    review: null,
    requestId: null,
    error: null,
    original: true,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

describe("InboxTable", () => {
  it("says a document's original was deleted, and keeps its request link", () => {
    const html = renderToStaticMarkup(
      <InboxTable
        canReview
        items={[
          item({
            status: "stored",
            original: false,
            requestId: "5b1f0f7e-0000-4000-8000-000000000002",
          }),
          item({
            id: "5b1f0f7e-0000-4000-8000-000000000003",
            name: "kept.pdf",
          }),
        ]}
      />,
    );
    expect(html.match(/Original deleted; its record stays\./g)).toHaveLength(1);
    expect(html).toContain("/requests/5b1f0f7e-0000-4000-8000-000000000002");
  });

  it("shows each document's kind, status, fields to check and time", () => {
    const html = renderToStaticMarkup(
      <InboxTable
        canReview
        items={[
          item({
            status: "awaiting_review",
            kind: "invoice",
            review: ["total", "dueDate"],
          }),
        ]}
      />,
    );

    expect(html).toContain("invoice.pdf");
    // The row is the target of a notification's link, /admin/inbox#<id>.
    expect(html).toContain('id="5b1f0f7e-0000-4000-8000-000000000001"');
    expect(html).toContain(">Invoice<");
    expect(html).toContain(">Needs review<");
    expect(html).toContain("total, dueDate");
    expect(html).toContain("Dec 16, 2026, 3:00 PM UTC");
    expect(html).toMatch(/<button[^>]*>Approve<\/button>/);
    expect(html).toMatch(/<button[^>]*>Reject<\/button>/);
  });

  it("shows a viewer the document waiting for review, without the review buttons", () => {
    const html = renderToStaticMarkup(
      <InboxTable
        canReview={false}
        items={[item({ status: "awaiting_review", kind: "invoice" })]}
      />,
    );
    expect(html).toContain(">Needs review<");
    expect(html).not.toContain("Approve");
    expect(html).not.toContain("Reject");
  });

  it("links a filed document to its request, and shows a failed one's error", () => {
    const html = renderToStaticMarkup(
      <InboxTable
        canReview
        items={[
          item({
            status: "stored",
            kind: "email",
            requestId: "5b1f0f7e-0000-4000-8000-0000000000aa",
          }),
          item({
            id: "5b1f0f7e-0000-4000-8000-000000000002",
            status: "failed",
            error: "The model is overloaded.",
          }),
        ]}
      />,
    );

    expect(html).toContain(">Filed<");
    expect(html).toMatch(
      /href="\/requests\/5b1f0f7e-0000-4000-8000-0000000000aa"[^>]*>See the request</,
    );
    expect(html).toContain(">Failed<");
    expect(html).toContain("The model is overloaded.");
    expect(html).not.toContain(">Approve<");
  });

  it("groups a waiting document's review buttons under its name", () => {
    const waiting = renderToStaticMarkup(
      <InboxTable
        canReview
        items={[item({ status: "awaiting_review", name: "invoice-6.pdf" })]}
      />,
    );
    const stored = renderToStaticMarkup(
      <InboxTable
        canReview
        items={[
          item({
            status: "stored",
            name: "invoice-6.pdf",
            requestId: "5b1f0f7e-0000-4000-8000-0000000000aa",
          }),
        ]}
      />,
    );

    expect(waiting).toContain('role="group" aria-label="Review invoice-6.pdf"');
    expect(stored).not.toContain('role="group"');
  });

  it("says so when the inbox is empty", () => {
    expect(renderToStaticMarkup(<InboxTable canReview items={[]} />)).toContain(
      "No documents yet.",
    );
  });

  it("keeps refreshing while a document is still being read", () => {
    expect(isRunning(item({ status: "received" }))).toBe(true);
    expect(isRunning(item({ status: "extracted" }))).toBe(true);
    expect(isRunning(item({ status: "awaiting_review" }))).toBe(false);
    expect(isRunning(item({ status: "stored" }))).toBe(false);
  });
});

describe("Outbox", () => {
  it("lists the messages newest first, with their recipient and link", () => {
    const html = renderToStaticMarkup(
      <Outbox
        notifications={[
          {
            id: "5b1f0f7e-0000-4000-8000-0000000000b1",
            recipient: "finance-reviewers",
            message: "Check total.",
            link: "/admin/inbox#x",
            createdAt: AT,
          },
          {
            id: "5b1f0f7e-0000-4000-8000-0000000000b2",
            recipient: "admin",
            message: "Filed it.",
            link: null,
            createdAt: AT,
          },
        ]}
      />,
    );

    expect(html.indexOf("Filed it.")).toBeLessThan(
      html.indexOf("Check total."),
    );
    expect(html).toContain("finance-reviewers");
    expect(html).toMatch(/href="\/admin\/inbox#x"/);
  });

  it("says when there is nothing to send", () => {
    expect(renderToStaticMarkup(<Outbox notifications={[]} />)).toContain(
      "Nothing to send yet.",
    );
  });
});
