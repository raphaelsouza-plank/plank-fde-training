import { inngest } from "./client";
import {
  documentReceived,
  documentReviewed,
  remindersRequested,
} from "./events";

/**
 * WorkBot's Inngest functions, the 3 that /api/inngest serves. For now each does the
 * least, so the engine can list and run them; the approval workflow and the reminders
 * are filled in later.
 */

/** How long a document's record waits for its review. */
export const REVIEW_TIMEOUT = "7d";

/**
 * document-approval: on document/received, waits for that document's
 * document/reviewed, up to REVIEW_TIMEOUT, and returns the decision ("expired" when no
 * review came). When a run uses up its retries, Inngest raises inngest/function.failed
 * and onFailure, served as its own function, handles it: there is no dead-letter queue.
 */
export const documentApproval = inngest.createFunction(
  {
    id: "document-approval",
    triggers: [documentReceived],
    onFailure: async ({ error, event }) => {
      console.error(
        `document-approval failed for ${JSON.stringify(event.data.event.data)}: ${error.message}`,
      );
      return { failed: true };
    },
  },
  async ({ event, step }) => {
    const review = await step.waitForEvent("wait-for-review", {
      event: documentReviewed,
      timeout: REVIEW_TIMEOUT,
      if: "async.data.documentId == event.data.documentId",
    });
    return {
      documentId: event.data.documentId,
      decision: review?.data.decision ?? "expired",
    };
  },
);

/** reminders: on reminders/requested; sends nothing yet. */
export const reminders = inngest.createFunction(
  { id: "reminders", triggers: [remindersRequested] },
  async ({ event }) => ({ documentId: event.data.documentId, sent: 0 }),
);

export const functions = [documentApproval, reminders];
