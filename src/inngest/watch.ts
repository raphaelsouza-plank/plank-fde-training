import { cron } from "inngest";

import { config } from "@/lib/config";
import { notifiedSince, notify } from "@/lib/notify";
import { traceTotals } from "@/lib/tracing";

import { inngest } from "./client";
import { watchRequested } from "./events";

/** Who the watch's alerts go to. */
export const OPS = "ops";
/** A failure rate over this, in the last hour, is an alert. */
const FAILURE_RATE = 0.1;
/** ...but only across at least this many calls, so 1 failure in 3 isn't one. */
const MIN_CALLS = 10;
/**
 * Taken off each alert's quiet window: an alert is written a few seconds after the hour,
 * so without it the next hour's run would find it "within the hour" and skip a lasting
 * outage every other hour.
 */
const MARGIN_HOURS = 5 / 60;

/**
 * The alerts the traces call for, each with its link, which names it in the outbox,
 * and the hours within which it isn't sent again: a failure rate over 10% across at
 * least 10 calls in the last hour, and a day's spend over `dailyDollars`.
 */
export function alertsFor(
  hour: { calls: number; errors: number },
  day: { dollars: number },
  dailyDollars: number,
): { message: string; link: string; quietHours: number }[] {
  const alerts = [];
  if (hour.calls >= MIN_CALLS && hour.errors / hour.calls > FAILURE_RATE) {
    alerts.push({
      message: `${hour.errors} of ${hour.calls} model calls failed in the last hour (${Math.round((hour.errors / hour.calls) * 100)}%, over ${FAILURE_RATE * 100}%).`,
      link: "/admin/traces#failures",
      quietHours: 1,
    });
  }
  if (day.dollars > dailyDollars) {
    alerts.push({
      message: `Model calls cost $${day.dollars.toFixed(2)} in the last day, over the $${dailyDollars.toFixed(2)} limit (ALERT_DAILY_DOLLARS).`,
      link: "/admin/traces#spend",
      quietHours: 24,
    });
  }
  return alerts;
}

/**
 * watch: every hour, and whenever watch/requested is sent. The check step reads the
 * traces of the last hour and the last day and keeps the alerts not already sent within
 * their window (an hour for failures, a day for spend); an alert-<n> step writes each
 * one to the outbox for ops, so a retry never sends one twice.
 */
export const watch = inngest.createFunction(
  { id: "watch", triggers: [cron("0 * * * *"), watchRequested] },
  async ({ step }) => {
    const alerts = await step.run("check", async () => {
      const [hour, day] = await Promise.all([traceTotals(1), traceTotals(24)]);
      const due = alertsFor(hour, day, config.alertDailyDollars);
      const quiet = await Promise.all(
        due.map((alert) =>
          notifiedSince(alert.link, alert.quietHours - MARGIN_HOURS),
        ),
      );
      return due.filter((_, i) => !quiet[i]);
    });
    for (const [n, alert] of alerts.entries()) {
      await step.run(`alert-${n + 1}`, () =>
        notify(OPS, alert.message, alert.link),
      );
    }
    return { alerts: alerts.length };
  },
);
