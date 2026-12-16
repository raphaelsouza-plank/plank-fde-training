import { cron } from "inngest";

import { waitingSince } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { openRequestsOlderThan } from "@/lib/requests";

import { inngest } from "./client";
import { inboxLink, reviewersOf, teamOf } from "./document-approval";
import { remindersRequested } from "./events";

/** A review waiting this many hours or more gets a nudge. */
export const REVIEW_REMINDER_HOURS = 24;
/** A request open this many days or more gets a check-in. */
export const STALE_REQUEST_DAYS = 7;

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
      (await waitingSince(REVIEW_REMINDER_HOURS)).map((item) => ({
        id: item.id,
        name: item.name,
        review: item.review ?? [],
        reviewers:
          item.kind && item.record
            ? reviewersOf(teamOf(item.kind, item.record))
            : reviewersOf("operations"),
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
      (await openRequestsOlderThan(STALE_REQUEST_DAYS)).map((request) => ({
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
