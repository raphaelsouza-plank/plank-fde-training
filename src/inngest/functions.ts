import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";
import { watch } from "./watch";

/**
 * WorkBot's Inngest functions, the 4 that /api/inngest serves: document-approval
 * (src/inngest/document-approval.ts), its failure handler, which Inngest serves as a
 * function of its own, reminders (src/inngest/reminders.ts) and watch
 * (src/inngest/watch.ts).
 */
export const functions = [documentApproval, reminders, watch];
