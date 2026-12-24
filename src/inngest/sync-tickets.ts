import { cron } from "inngest";

import { syncTickets } from "@/lib/github";

import { inngest } from "./client";
import { ticketsSyncRequested } from "./events";

/**
 * Keeps the copy of the customer's tickets fresh: every 15 minutes, and on
 * tickets/sync-requested, it pulls what changed in GitHub since the last pull
 * (`syncTickets`, src/lib/github.ts). It does nothing when no repository is configured.
 * The pull is one step, which Inngest retries; while a token stays expired, the copy
 * stays as it was and /admin/tickets shows its age.
 */
export const syncTicketsJob = inngest.createFunction(
  {
    id: "sync-tickets",
    triggers: [cron("*/15 * * * *"), ticketsSyncRequested],
  },
  async ({ step }) => step.run("pull", () => syncTickets()),
);
