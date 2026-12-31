import type { UIMessage } from "ai";
import { z } from "zod";
/**
 * The channels a chat message can come by, and how the chat page names them. Kept apart
 * from `history.ts` and `channels.ts`, which reach the database, so the chat page's
 * client components can read a message's channel too.
 */

/** The channels a message can come by. */
export const CHANNELS = [
  "web",
  "sms",
  "whatsapp",
  "imessage",
  "slack",
] as const;
export type Channel = (typeof CHANNELS)[number];

/** How a channel reads on the chat page, beside a message that came by it. */
export const CHANNEL_NAMES: Record<Channel, string> = {
  web: "the web",
  sms: "SMS",
  whatsapp: "WhatsApp",
  imessage: "iMessage",
  slack: "Slack",
};

/** A message's channel, from its metadata: null when it names none. */
export function channelOf(message: UIMessage): Channel | null {
  const channel = (message.metadata as { channel?: unknown } | undefined)
    ?.channel;
  return (CHANNELS as readonly unknown[]).includes(channel)
    ? (channel as Channel)
    : null;
}

/** `message` marked with `channel`, unless it already names one. */
export function marked(message: UIMessage, channel: Channel): UIMessage {
  return channelOf(message)
    ? message
    : {
        ...message,
        metadata: { ...(message.metadata as object | undefined), channel },
      };
}

/** How many minutes a link code links for. */
export const LINK_CODE_MINUTES = 10;

/** The message that links an address, as the sender types it: `link <code>`. */
export const linkMessage = (code: string) => `link ${code}`;

/** What a Server Function that makes a link code answers. */
export type LinkResult =
  { code: string; expiresAt: string } | { error: string };

/** What a sender writes on any channel: 1 to 10,000 characters, trimmed, no NUL. */
export const MessageTextSchema = z
  .string()
  .trim()
  .min(1, "The message is empty.")
  .max(10_000)
  .refine((text) => !text.includes("\u0000"), "The message can't contain NUL.");
