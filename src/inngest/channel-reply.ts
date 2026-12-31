import { costsATurn, receive } from "@/lib/channels";
import { rememberExchange } from "@/lib/memory";
import {
  deliver,
  giveUp,
  queue,
  repliesLastHour,
  REPLIES_PER_HOUR,
} from "@/lib/outbound";
import { modelFor } from "@/lib/routing";

import { inngest } from "./client";
import { channelReceived } from "./events";

/** Retries after the first attempt, for each step. */
export const STEP_RETRIES = 4;

/**
 * channel-reply: a message texted to the customer's number, by SMS or WhatsApp, answered
 * in the sender's conversation. Each run is one message, the event's id Twilio's id of
 * it, so a redelivery is the same run; messages from one address run one at a time, in
 * order, so the hourly count holds and the conversation reads in order.
 *
 * 1. turn: a message that costs a turn, past REPLIES_PER_HOUR replies to the address
 *    this hour, gets nothing (no row, no reply), while STOP, START and a link always get
 *    through; otherwise `receive` (src/lib/channels.ts), which also handles STOP, START
 *    and `link <code>`. No answer (an address that sent STOP) ends the run;
 * 2. queue: the reply stored in `outbound`, once;
 * 3. send: `deliver` (src/lib/outbound.ts), which sends it once; a 429 or a 5xx throws
 *    and the step retries, and any other refusal fails for good;
 * 4. remember: for a turn of a conversation, what the exchange taught WorkBot about the
 *    person, on the small model.
 *
 * After the last retry of any step, onFailure marks the reply failed, unless Twilio
 * took it, so a reply never stays queued or retrying.
 */
export const channelReply = inngest.createFunction(
  {
    id: "channel-reply",
    retries: STEP_RETRIES,
    triggers: [channelReceived],
    concurrency: { key: "event.data.address", limit: 1 },
    onFailure: async ({ event, error }) => {
      const id = (event.data.event.data as { id: string }).id;
      await giveUp(id, error.message);
      return { id, status: "failed" as const };
    },
  },
  async ({ event, step }) => {
    const { id, channel, address, text } = event.data;

    const answer = await step.run("turn", async () => {
      // The cap is on turns: STOP, START and a link always get through.
      if (
        costsATurn(text) &&
        (await repliesLastHour(channel, address)) >= REPLIES_PER_HOUR
      ) {
        return null;
      }
      return receive(channel, address, text);
    });
    if (!answer?.reply.trim()) return { id, status: "unanswered" as const };

    await step.run("queue", () =>
      queue({
        id,
        person: answer.person,
        channel,
        address,
        body: answer.reply,
      }),
    );
    const delivered = await step.run("send", () => deliver(id));

    if (answer.turn) {
      await step.run("remember", () =>
        rememberExchange({
          visitor: answer.person,
          model: modelFor("extract"),
          exchange: { user: text, assistant: answer.reply },
        }),
      );
    }

    return { id, status: delivered.state };
  },
);
