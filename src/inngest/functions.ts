import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";

/**
 * WorkBot's Inngest functions, the 3 that /api/inngest serves: document-approval
 * (src/inngest/document-approval.ts), its failure handler, which Inngest serves as a
 * function of its own, and reminders (src/inngest/reminders.ts).
 */
export const functions = [documentApproval, reminders];
