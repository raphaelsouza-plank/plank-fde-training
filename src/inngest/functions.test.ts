import { InngestTestEngine } from "@inngest/test";
import { describe, expect, it } from "vitest";

import { reminders } from "./functions";

const DOCUMENT = {
  documentId: "5b1f0f7e-0000-4000-8000-000000000001",
  requestId: "5b1f0f7e-0000-4000-8000-000000000002",
};

// document-approval isn't run here: @inngest/test 1.0.0 hands a mocked waitForEvent
// result to inngest 4's schema check as a promise, which the check rejects. The serve
// route's test shows it is registered, with its failure handler.

describe("reminders", () => {
  it("runs on reminders/requested and sends nothing yet", async () => {
    const t = new InngestTestEngine({ function: reminders });

    const { result } = await t.execute({
      events: [{ name: "reminders/requested", data: DOCUMENT }],
    });

    expect(result).toEqual({ documentId: DOCUMENT.documentId, sent: 0 });
  });
});
