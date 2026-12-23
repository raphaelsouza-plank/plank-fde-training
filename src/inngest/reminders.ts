import { cron } from "inngest";

import { customer } from "@/lib/customer";
import { waitingSince } from "@/lib/inbox";
import { notifiedSince, notify } from "@/lib/notify";
import { type Team } from "@/lib/request-model";
import { openRequestsOlderThan } from "@/lib/requests";

import { inngest } from "./client";
import { inboxLink, reviewersOf, teamOf } from "./document-approval";
import { remindersRequested } from "./events";

/** A review waiting this many hours or more gets a nudge. */
export const REVIEW_REMINDER_HOURS = 24;
/** A request open this many days or more gets a check-in. */
export const STALE_REQUEST_DAYS = 7;
/**
 * An item with a message in the last this many hours is skipped, so the daily run and
 * a "Run the reminders now" don't nudge it twice.
 */
export const QUIET_HOURS = 20;

/** The team a waiting document's reviewers belong to; the customer's `filing.other` when unknown. */
function reviewTeam(item: {
  kind: Parameters<typeof teamOf>[0] | null;
  record: Record<string, unknown> | null;
}): Team {
  if (!item.kind || !item.record) return customer.filing.other;
  try {
    return teamOf(item.kind, item.record);
  } catch {
    // A record that can't make a request still gets its reminder.
    return customer.filing.other;
  }
}

/** Keeps the items with no message about their link in the last QUIET_HOURS. */
async function notRecentlyNotified<T>(
  items: T[],
  link: (item: T) => string,
): Promise<T[]> {
  const quiet = await Promise.all(
    items.map(async (item) => !(await notifiedSince(link(item), QUIET_HOURS))),
  );
  return items.filter((_, index) => quiet[index]);
}

/**
 * reminders: every morning at 9 (UTC), and whenever reminders/requested is sent (the
 * inbox page's "Run the reminders now"). find-waiting finds the documents that have
 * waited a day or more for review, and a remind-<id> step nudges each one's reviewers;
 * find-stale finds the requests open a week or more, and a check-in-<id> step checks in
 * with each one's team (a mail integration would map a team to its addresses). Each
 * nudge is its own step, so a retry never sends one twice. The steps return only ids
 * and names: a step's result is serialized.
 */
export const reminders = inngest.createFunction(
  {
    id: "reminders",
    triggers: [cron("0 9 * * *"), remindersRequested],
  },
  async ({ step }) => {
    const waiting = await step.run("find-waiting", async () =>
      (
        await notRecentlyNotified(
          await waitingSince(REVIEW_REMINDER_HOURS),
          (item) => inboxLink(item.id),
        )
      ).map((item) => ({
        id: item.id,
        name: item.name,
        review: item.review ?? [],
        reviewers: reviewersOf(reviewTeam(item)),
      })),
    );
    for (const item of waiting) {
      await step.run(`remind-${item.id}`, async () => {
        await notify(
          item.reviewers,
          `Reminder: "${item.name}" has waited over a day for review` +
            (item.review.length > 0
              ? ` (check ${item.review.join(", ")}).`
              : "."),
          inboxLink(item.id),
        );
      });
    }

    const stale = await step.run("find-stale", async () =>
      (
        await notRecentlyNotified(
          await openRequestsOlderThan(STALE_REQUEST_DAYS),
          (request) => `/requests/${request.id}`,
        )
      ).map((request) => ({
        id: request.id,
        title: request.title,
        team: request.team,
      })),
    );
    for (const request of stale) {
      await step.run(`check-in-${request.id}`, async () => {
        await notify(
          request.team,
          `Checking in: "${request.title}" has been open for over a week.`,
          `/requests/${request.id}`,
        );
      });
    }

    return { reminded: waiting.length, checkedIn: stale.length };
  },
);
