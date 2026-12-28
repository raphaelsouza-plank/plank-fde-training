import { cron } from "inngest";

import { syncContacts } from "@/lib/documents";
import { reconcileTickets, syncTickets } from "@/lib/github";
import { syncRequests } from "@/lib/requests";

import { inngest } from "./client";
import { ticketsSyncRequested } from "./events";

/**
 * Keeps the copy of the customer's tickets fresh, every 15 minutes and on
 * tickets/sync-requested, in 3 steps Inngest retries one by one: the GitHub issues
 * changed since the newest `updated_at` the pulls have seen (`syncTickets`, which skips
 * without a repository), every WorkBot request as a ticket, and every document's
 * contact. While a token stays expired, the issues step fails and the copy stays as it
 * was; the webhook (/api/webhooks/github) brings changes in between.
 */
export const syncJob = inngest.createFunction(
  {
    id: "sync-tickets",
    triggers: [cron("*/15 * * * *"), ticketsSyncRequested],
  },
  async ({ step }) => ({
    issues: await step.run("issues", () => syncTickets()),
    requests: await step.run("requests", () => syncRequests()),
    contacts: await step.run("contacts", () => syncContacts()),
  }),
);

/**
 * Every night at 03:00 UTC, reconciles the copy with GitHub (`reconcileTickets`): a full
 * pull of the open and the closed issues, which logs how many the copy missed and how
 * many are gone, and drops the gone rows.
 */
export const reconcileJob = inngest.createFunction(
  { id: "reconcile", triggers: [cron("0 3 * * *")] },
  async ({ step }) => step.run("reconcile", () => reconcileTickets()),
);
