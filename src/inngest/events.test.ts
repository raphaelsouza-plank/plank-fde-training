import { describe, expect, it } from "vitest";

import {
  DocumentReceivedSchema,
  DocumentReviewedSchema,
  RemindersRequestedSchema,
} from "./events";

const ID = "5b1f0f7e-0000-4000-8000-000000000001";
const REQUEST = "5b1f0f7e-0000-4000-8000-000000000002";

describe("the event schemas", () => {
  it("take a received document and a reminders request by their ids", () => {
    for (const schema of [DocumentReceivedSchema, RemindersRequestedSchema]) {
      expect(
        schema.safeParse({ documentId: ID, requestId: REQUEST }).success,
      ).toBe(true);
      expect(
        schema.safeParse({ documentId: "doc-1", requestId: REQUEST }).success,
      ).toBe(false);
      expect(schema.safeParse({ documentId: ID }).success).toBe(false);
    }
  });

  it("take a review with a decision and the corrected fields", () => {
    expect(
      DocumentReviewedSchema.safeParse({
        documentId: ID,
        decision: "approved",
        corrected: { total: 1551.35 },
      }).success,
    ).toBe(true);
    expect(
      DocumentReviewedSchema.safeParse({
        documentId: ID,
        decision: "rejected",
        corrected: {},
      }).success,
    ).toBe(true);
  });

  it("refuse a decision that isn't approved or rejected, or a review without its corrections", () => {
    expect(
      DocumentReviewedSchema.safeParse({
        documentId: ID,
        decision: "maybe",
        corrected: {},
      }).success,
    ).toBe(false);
    expect(
      DocumentReviewedSchema.safeParse({ documentId: ID, decision: "approved" })
        .success,
    ).toBe(false);
  });
});
