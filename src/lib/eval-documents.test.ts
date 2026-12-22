import { describe, expect, it } from "vitest";

import { documentScore } from "./eval-documents";
import type { DocumentResult } from "./extract-eval";

/** A document's result: an invoice with 4 fields, `right` of them right. */
function invoice(right: number, classified: DocumentResult["classified"]) {
  return {
    file: "invoice.html",
    kind: "invoice",
    classified,
    fields: Array.from({ length: 4 }, (_, i) => ({
      field: `f${i}`,
      expected: i,
      actual: i < right ? i : null,
      right: i < right,
    })),
    attempts: 1,
    error: null,
  } satisfies DocumentResult;
}

describe("documentScore", () => {
  it("is the share of the expected fields that came out right", () => {
    expect(documentScore(invoice(4, "invoice"))).toBe(1);
    expect(documentScore(invoice(3, "invoice"))).toBe(0.75);
    expect(documentScore(invoice(0, "invoice"))).toBe(0);
  });

  it("is 0 when the document was classified as another kind, or not at all", () => {
    expect(documentScore(invoice(4, "letter"))).toBe(0);
    expect(documentScore(invoice(4, null))).toBe(0);
  });
});
