import { eventType } from "inngest";
import { z } from "zod";

/**
 * The events WorkBot's Inngest functions run on, each with a Zod schema that Inngest
 * checks when one is sent, so a function always gets the shape it expects.
 */

/** A document was filed as a request and its record waits for a person's review. */
export const DocumentReceivedSchema = z.object({
  documentId: z.uuid(),
  requestId: z.uuid(),
});
export const documentReceived = eventType("document/received", {
  schema: DocumentReceivedSchema,
});

/** The decisions a reviewer can make on a document's record. */
export const REVIEW_DECISIONS = ["approved", "rejected"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/**
 * A person reviewed a document: the decision, and the fields they corrected, by name,
 * with their new values (none when the record was right).
 */
export const DocumentReviewedSchema = z.object({
  documentId: z.uuid(),
  decision: z.enum(REVIEW_DECISIONS),
  corrected: z.record(z.string(), z.unknown()),
});
export const documentReviewed = eventType("document/reviewed", {
  schema: DocumentReviewedSchema,
});

/** Someone asked for reminders about a document still waiting for its review. */
export const RemindersRequestedSchema = z.object({
  documentId: z.uuid(),
  requestId: z.uuid(),
});
export const remindersRequested = eventType("reminders/requested", {
  schema: RemindersRequestedSchema,
});
