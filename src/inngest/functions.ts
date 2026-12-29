import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";
import { retention } from "./retention";
import { reconcileJob, syncJob } from "./sync";
import { watch } from "./watch";

/**
 * WorkBot's Inngest functions, the 7 that /api/inngest serves: document-approval
 * (src/inngest/document-approval.ts), its failure handler, which Inngest serves as a
 * function of its own, reminders (src/inngest/reminders.ts), watch
 * (src/inngest/watch.ts), sync-tickets and reconcile (src/inngest/sync.ts), and
 * retention (src/inngest/retention.ts).
 */
export const functions = [
  documentApproval,
  reminders,
  watch,
  syncJob,
  reconcileJob,
  retention,
];
