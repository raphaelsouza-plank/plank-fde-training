import { channelReply } from "./channel-reply";
import { documentApproval } from "./document-approval";
import { reminders } from "./reminders";
import { retention } from "./retention";
import { reconcileJob, syncJob } from "./sync";
import { watch } from "./watch";

/**
 * WorkBot's Inngest functions, the 9 that /api/inngest serves: channel-reply
 * (src/inngest/channel-reply.ts) and its failure handler, document-approval
 * (src/inngest/document-approval.ts), its failure handler, which Inngest serves as a
 * function of its own, reminders (src/inngest/reminders.ts), watch
 * (src/inngest/watch.ts), sync-tickets and reconcile (src/inngest/sync.ts), and
 * retention (src/inngest/retention.ts).
 */
export const functions = [
  channelReply,
  documentApproval,
  reminders,
  watch,
  syncJob,
  reconcileJob,
  retention,
];
