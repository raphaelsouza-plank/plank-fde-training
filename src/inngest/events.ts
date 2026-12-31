import { eventType } from "inngest";
import { z } from "zod";

import { InboundSchema } from "@/lib/twilio";

/**
 * The events WorkBot's Inngest functions run on, each with a Zod schema that Inngest
 * checks when one is sent, so a function always gets the shape it expects. Each names a
 * document by `id`, its row in the inbox (src/lib/inbox.ts): the request it becomes
 * doesn't exist until the workflow files it.
 */

const Item = z.object({ id: z.uuid() });

/** A document arrived in the inbox, for the document-approval workflow. */
export const DocumentReceivedSchema = Item;
export const documentReceived = eventType("document/received", {
  schema: DocumentReceivedSchema,
});

/** The decisions a reviewer can make on a document's record. */
export const REVIEW_DECISIONS = ["approved", "rejected"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/**
 * A person reviewed a document: the decision, and the fields they corrected, by name,
 * with their new values (none when the record was right).
 */
export const DocumentReviewedSchema = Item.extend({
  decision: z.enum(REVIEW_DECISIONS),
  corrected: z.record(z.string(), z.unknown()),
});
export const documentReviewed = eventType("document/reviewed", {
  schema: DocumentReviewedSchema,
});

/**
 * Someone asked for the reminders to run now, as they do every morning: about every
 * review that has waited over a day and every request open over a week.
 */
export const RemindersRequestedSchema = z.object({});
export const remindersRequested = eventType("reminders/requested", {
  schema: RemindersRequestedSchema,
});

/** Someone asked the watch to check the traces now, as it does every hour. */
export const WatchRequestedSchema = z.object({});
export const watchRequested = eventType("watch/requested", {
  schema: WatchRequestedSchema,
});

/** Someone asked for the tickets to be pulled now, as they are every 15 minutes. */
export const TicketsSyncRequestedSchema = z.object({});
export const ticketsSyncRequested = eventType("tickets/sync-requested", {
  schema: TicketsSyncRequestedSchema,
});

/**
 * Someone texted the customer's number by SMS or WhatsApp, as Twilio's webhook took it
 * (src/lib/twilio.ts): Twilio's id of the message, which is also the event's id, so a
 * redelivery is the same run, the channel, the sender's number and the text.
 */
export const ChannelReceivedSchema = InboundSchema;
export const channelReceived = eventType("channel/received", {
  schema: ChannelReceivedSchema,
});
