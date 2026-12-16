import { inngest } from "./client";
import { documentApproval } from "./document-approval";
import { remindersRequested } from "./events";

/**
 * WorkBot's Inngest functions, the 3 that /api/inngest serves: document-approval
 * (src/inngest/document-approval.ts), its failure handler, which Inngest serves as a
 * function of its own, and reminders, which sends nothing yet.
 */

/** reminders: on reminders/requested; sends nothing yet. */
export const reminders = inngest.createFunction(
  { id: "reminders", triggers: [remindersRequested] },
  async ({ event }) => ({ id: event.data.id, sent: 0 }),
);

export const functions = [documentApproval, reminders];
