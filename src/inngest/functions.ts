import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";
import { reconcileJob, syncJob } from "./sync";
import { watch } from "./watch";

/**
 * WorkBot's Inngest functions, the 6 that /api/inngest serves: document-approval
 * (src/inngest/document-approval.ts), its failure handler, which Inngest serves as a
 * function of its own, reminders (src/inngest/reminders.ts), watch
 * (src/inngest/watch.ts), and sync-tickets and reconcile (src/inngest/sync.ts).
 */
export const functions = [
  documentApproval,
  reminders,
  watch,
  syncJob,
  reconcileJob,
];
