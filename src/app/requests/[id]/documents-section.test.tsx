import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type StoredDocument } from "@/lib/documents";

import { DocumentsSection } from "./documents-section";

const DOCUMENT: StoredDocument = {
  id: "5b1f0f7e-0000-4000-8000-000000000001",
  requestId: "5b1f0f7e-0000-4000-8000-000000000002",
  type: "invoice",
  name: "invoice-6.pdf",
  data: {
    vendor: "Acme Supplies Co.",
    vendorEmail: null,
    vendorPhone: null,
    number: "INV-4471",
    issueDate: "2026-12-01",
    dueDate: "2026-12-31",
    currency: "USD",
    lines: [],
    subtotal: 1436.44,
    tax: 114.91,
    total: 1551.35,
    terms: null,
  },
  confidence: { vendor: 1, terms: 0.3 },
  review: ["terms"],
  path: "text",
  createdAt: new Date("2026-12-16T13:40:00Z"),
};

describe("DocumentsSection", () => {
  it("shows a filed document's name, when it was read, and its fields with Check on the doubtful ones", () => {
    const html = renderToStaticMarkup(
      <DocumentsSection documents={[DOCUMENT]} />,
    );

    expect(html).toMatch(/<h2[^>]*>Documents<\/h2>/);
    expect(html).toContain("invoice-6.pdf");
    expect(html).toContain("December 16, 2026 at 1:40 PM UTC");
    expect(html).toContain("INV-4471");
    expect(html).toContain("1,551.35");
    expect(html.match(/>Check</g)).toHaveLength(1);
    expect(html).toMatch(/Terms<span[^>]*title="WorkBot is 30% sure"/);
  });

  it("says how each document was read: from its text, from the file itself, or not at all before paths", () => {
    const html = renderToStaticMarkup(
      <DocumentsSection
        documents={[
          DOCUMENT,
          { ...DOCUMENT, id: `${DOCUMENT.id.slice(0, -1)}3`, path: "file" },
          { ...DOCUMENT, id: `${DOCUMENT.id.slice(0, -1)}4`, path: null },
        ]}
      />,
    );
    expect(html).toContain("read from its text on");
    expect(html).toContain("read from the file itself on");
    expect(html.match(/· read </g)).toHaveLength(1);
  });

  it("shows nothing for a request with no documents", () => {
    expect(renderToStaticMarkup(<DocumentsSection documents={[]} />)).toBe("");
  });
});
