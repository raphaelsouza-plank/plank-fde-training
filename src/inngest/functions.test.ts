import { InngestTestEngine } from "@inngest/test";
import { describe, expect, it } from "vitest";

import {
  documentApproval,
  failureNote,
  reminders,
  REVIEW_MATCH,
  REVIEW_TIMEOUT,
  reviewOutcome,
} from "./functions";

const DOCUMENT = {
  documentId: "5b1f0f7e-0000-4000-8000-000000000001",
  requestId: "5b1f0f7e-0000-4000-8000-000000000002",
};

// document-approval isn't run through @inngest/test: 1.0.0 hands a mocked waitForEvent
// result to inngest 4's schema check as a promise, which the check rejects. Its logic is
// tested as plain functions, and the serve route's test shows it is registered with its
// failure handler.
describe("document-approval", () => {
  it("waits only for the review of its own document, for 7 days", () => {
    expect(REVIEW_MATCH).toBe("async.data.documentId == event.data.documentId");
    expect(REVIEW_TIMEOUT).toBe("7d");
    expect(documentApproval.opts.triggers).toEqual([
      expect.objectContaining({ name: "document/received" }),
    ]);
    expect(documentApproval.opts.onFailure).toBeTypeOf("function");
  });

  it("returns the review's decision", () => {
    expect(
      reviewOutcome(DOCUMENT.documentId, { data: { decision: "rejected" } }),
    ).toEqual({ documentId: DOCUMENT.documentId, decision: "rejected" });
  });

  it("returns expired when no review came in time", () => {
    expect(reviewOutcome(DOCUMENT.documentId, null)).toEqual({
      documentId: DOCUMENT.documentId,
      decision: "expired",
    });
  });

  it("logs the failed run's event and error", () => {
    expect(failureNote(DOCUMENT, { message: "Database down" })).toBe(
      `document-approval failed for ${JSON.stringify(DOCUMENT)}: Database down`,
    );
  });
});

describe("reminders", () => {
  it("runs on reminders/requested and sends nothing yet", async () => {
    const t = new InngestTestEngine({ function: reminders });

    const { result } = await t.execute({
      events: [{ name: "reminders/requested", data: DOCUMENT }],
    });

    expect(result).toEqual({ documentId: DOCUMENT.documentId, sent: 0 });
  });
});
