import { cron } from "inngest";

import { customer } from "@/lib/customer";
import { purge } from "@/lib/retention";
import { DEFAULTS, resolve } from "@/lib/settings";

import { inngest } from "./client";

/**
 * retention: every night at 02:30 UTC, deletes what has outlived the deployment's
 * retention windows (the defaults, shortened by the customer's file) in one step
 * (src/lib/retention.ts), and returns how many rows each table lost.
 */
export const retention = inngest.createFunction(
  { id: "retention", triggers: [cron("30 2 * * *")] },
  async ({ step }) =>
    step.run("purge", () =>
      purge(resolve(DEFAULTS, customer.settings, { routes: null }).retention),
    ),
);
