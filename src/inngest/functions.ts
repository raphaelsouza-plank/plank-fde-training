import { inngest } from "./client";
import {
  documentReceived,
  documentReviewed,
  remindersRequested,
  type ReviewDecision,
} from "./events";

/**
 * WorkBot's Inngest functions, the 3 that /api/inngest serves. For now each does the
 * least, so the engine can list and run them; the approval workflow and the reminders
 * are filled in later.
 */

/** How long a document's record waits for its review. */
export const REVIEW_TIMEOUT = "7d";

/** Only the review of this run's document ends its wait. */
export const REVIEW_MATCH = "async.data.documentId == event.data.documentId";

/** What document-approval returns: the review's decision, or "expired" without one. */
export function reviewOutcome(
  documentId: string,
  review: { data: { decision: ReviewDecision } } | null,
): { documentId: string; decision: ReviewDecision | "expired" } {
  return { documentId, decision: review?.data.decision ?? "expired" };
}

/** What document-approval's failure handler logs, with the event the run failed on. */
export function failureNote(data: unknown, error: { message: string }): string {
  return `document-approval failed for ${JSON.stringify(data)}: ${error.message}`;
}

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
      console.error(failureNote(event.data.event.data, error));
      return { failed: true };
    },
  },
  async ({ event, step }) => {
    const review = await step.waitForEvent("wait-for-review", {
      event: documentReviewed,
      timeout: REVIEW_TIMEOUT,
      if: REVIEW_MATCH,
    });
    return reviewOutcome(event.data.documentId, review);
  },
);

/** reminders: on reminders/requested; sends nothing yet. */
export const reminders = inngest.createFunction(
  { id: "reminders", triggers: [remindersRequested] },
  async ({ event }) => ({ documentId: event.data.documentId, sent: 0 }),
);

export const functions = [documentApproval, reminders];
