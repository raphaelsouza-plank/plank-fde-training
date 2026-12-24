import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";
import { syncTicketsJob } from "./sync-tickets";
import { watch } from "./watch";

/**
 * WorkBot's Inngest functions, the 5 that /api/inngest serves: document-approval
 * (src/inngest/document-approval.ts), its failure handler, which Inngest serves as a
 * function of its own, reminders (src/inngest/reminders.ts), watch
 * (src/inngest/watch.ts) and sync-tickets (src/inngest/sync-tickets.ts).
 */
export const functions = [documentApproval, reminders, watch, syncTicketsJob];
