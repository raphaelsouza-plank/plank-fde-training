import { describe, expect, it } from "vitest";

import {
  DocumentReceivedSchema,
  DocumentReviewedSchema,
  RemindersRequestedSchema,
} from "./events";

const ID = "5b1f0f7e-0000-4000-8000-000000000001";

describe("the event schemas", () => {
  it("name a document by its inbox id", () => {
    expect(DocumentReceivedSchema.safeParse({ id: ID }).success).toBe(true);
    expect(DocumentReceivedSchema.safeParse({ id: "doc-1" }).success).toBe(
      false,
    );
    expect(DocumentReceivedSchema.safeParse({}).success).toBe(false);
    // A reminders run is about everything waiting, so it names nothing.
    expect(RemindersRequestedSchema.safeParse({}).success).toBe(true);
  });

  it("take a review with a decision and the corrected fields", () => {
    expect(
      DocumentReviewedSchema.safeParse({
        id: ID,
        decision: "approved",
        corrected: { total: 1551.35 },
      }).success,
    ).toBe(true);
    expect(
      DocumentReviewedSchema.safeParse({
        id: ID,
        decision: "rejected",
        corrected: {},
      }).success,
    ).toBe(true);
  });

  it("refuse a decision that isn't approved or rejected, or a review without its corrections", () => {
    expect(
      DocumentReviewedSchema.safeParse({
        id: ID,
        decision: "maybe",
        corrected: {},
      }).success,
    ).toBe(false);
    expect(
      DocumentReviewedSchema.safeParse({ id: ID, decision: "approved" })
        .success,
    ).toBe(false);
  });
});
