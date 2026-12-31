import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { generateId, type UIMessage } from "ai";
import { z } from "zod";

import { answer, prepare } from "./assistant.ts";
import { getUser } from "./auth.ts";
import { marked } from "./channel-names.ts";
import { chatTools, checkMessages, webTools } from "./chat.ts";
import { query } from "./db.ts";
import { loadConversation, saveConversation } from "./history.ts";
import { modelFor } from "./routing.ts";

/**
 * One person across channels. Each sender on a channel other than the web (a phone
 * number on SMS, WhatsApp or iMessage, a Slack account) has a row in `channels`: the
 * person behind it, the conversation it continues, when it last wrote and whether it
 * opted out. A sender who never linked is a person of their own, such as
 * `whatsapp:+15105550142`, with a conversation of their own and the tools for
 * customers. Sending `link <code>`, a code made for a person and a conversation by
 * `linkCode`, makes that address theirs: it continues that conversation, with the
 * tools of their role when they are a WorkBot user.
 *
 * `receive` is the one way in, for the channels' webhooks to call (not built yet).
 */

/** The code's characters: no look-alikes (no 0, O, 1 or I). 32 of them, 5 bits each. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/** A code's length: 8 characters, 40 bits. */
export const CODE_LENGTH = 8;
/** How long a code links: 10 minutes. */
export const CODE_TTL_MS = 10 * 60 * 1000;

/** A message a sender may link with: `link`, then a code, nothing else. */
const LINK = /^\s*link\s+(\S+)\s*$/i;

/** A phone number in E.164 form: a plus, then 7 to 15 digits, the first not 0. */
const PhoneSchema = z
  .string()
  .regex(/^\+[1-9]\d{6,14}$/, "A phone number must be in E.164 form.");

/** A sender: a channel other than the web, and an address in that channel's form. */
export const SenderSchema = z.discriminatedUnion("channel", [
  z.object({ channel: z.literal("sms"), address: PhoneSchema }),
  z.object({ channel: z.literal("whatsapp"), address: PhoneSchema }),
  z.object({ channel: z.literal("imessage"), address: PhoneSchema }),
  z.object({
    channel: z.literal("slack"),
    address: z
      .string()
      .regex(
        /^[UW][A-Z0-9]{8,20}$/,
        "A Slack user id is U or W, then 8 to 20 letters and digits.",
      ),
  }),
]);
export type Sender = z.infer<typeof SenderSchema>;

/** What a sender writes: 1 to 10,000 characters, no NUL. */
const TextSchema = z
  .string()
  .trim()
  .min(1, "The message is empty.")
  .max(10_000)
  .refine((text) => !text.includes("\u0000"), "The message can't contain NUL.");

/** A code's fingerprint, as it is stored: the SHA-256 of the code, in capitals. */
function fingerprint(code: string): string {
  return createHash("sha256").update(code.toUpperCase()).digest("hex");
}

/**
 * A new code that links the address it is sent from to `person` and `conversation`,
 * for CODE_TTL_MS. Only its fingerprint is stored. It replaces any code the person had,
 * so each person holds at most one, and expired codes go with it.
 */
export async function linkCode(
  person: string,
  conversation: string,
): Promise<{ code: string; expiresAt: Date }> {
  // 32 characters: each byte's low 5 bits pick one evenly.
  const code = Array.from(
    randomBytes(CODE_LENGTH),
    (byte) => CODE_ALPHABET[byte & 31],
  ).join("");
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  await query(
    `WITH gone AS (
       DELETE FROM link_codes WHERE person = $2 OR expires_at <= now())
     INSERT INTO link_codes (hash, person, conversation, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [fingerprint(code), person, conversation, expiresAt.toISOString()],
  );
  return { code, expiresAt };
}

/** A sender's row: whose it is, the conversation it continues, whether it opted out. */
type Row = { person: string; conversation: string; opted_out: boolean };

/**
 * The code `code` used up for `sender`: in one statement it is deleted, so it links
 * once, and the sender's row points at its person and conversation. A wrong, used or
 * expired code, or an address that opted out, changes nothing: null.
 */
async function redeem(sender: Sender, code: string): Promise<Row | null> {
  const [row] = await query<Row>(
    `WITH code AS (
       DELETE FROM link_codes
       WHERE hash = $3 AND expires_at > now()
         AND NOT EXISTS (
           SELECT 1 FROM channels
           WHERE channel = $1 AND address = $2 AND opted_out)
       RETURNING person, conversation)
     INSERT INTO channels (channel, address, person, conversation)
     SELECT $1, $2, person, conversation FROM code
     ON CONFLICT (tenant, channel, address) DO UPDATE
       SET person = EXCLUDED.person, conversation = EXCLUDED.conversation,
           last_seen = now()
     RETURNING person, conversation, opted_out`,
    [sender.channel, sender.address, fingerprint(code)],
  );
  return row ?? null;
}

/**
 * The sender's row, its last write set to now. A sender seen for the first time gets
 * one: a person of their own, `<channel>:<address>`, and a new conversation, a random
 * id no one else can name.
 */
async function touch(sender: Sender): Promise<Row> {
  const [row] = await query<Row>(
    `INSERT INTO channels (channel, address, person, conversation)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant, channel, address) DO UPDATE SET last_seen = now()
     RETURNING person, conversation, opted_out`,
    [
      sender.channel,
      sender.address,
      `${sender.channel}:${sender.address}`,
      crypto.randomUUID(),
    ],
  );
  return row!;
}

/** Whether `sender` has a row, and it opted out. */
async function optedOut(sender: Sender): Promise<boolean> {
  const [row] = await query<{ opted_out: boolean }>(
    `SELECT opted_out FROM channels WHERE channel = $1 AND address = $2`,
    [sender.channel, sender.address],
  );
  return row?.opted_out ?? false;
}

/**
 * Who the tools run for: a WorkBot user's role when `person` is one (`user:<id>`, as
 * `memoryOwner` names them), else no one, the tools for customers.
 */
async function callerOf(person: string) {
  const id = /^user:(.+)$/.exec(person)?.[1];
  const user = id ? await getUser(id).catch(() => null) : null;
  return user ? { role: user.role, noteOwner: person } : null;
}

/** What a linked sender is told. */
export const LINKED =
  "Linked: this conversation continues the one you started.";
/** What a sender of a wrong, used or expired code is told. */
export const NOT_LINKED =
  "That code didn't link anything: it is wrong, used or past its 10 minutes. Make a new one and send it again.";

/**
 * Answers a message from `channel` and `address`, which are checked first: anything
 * else throws. `link <code>` links the address (LINKED, or NOT_LINKED when the code
 * doesn't); any other message is a turn of the sender's conversation, as the person
 * behind the address, with the tools their role reaches, and the reply is saved with
 * the question once it is whole. An address that opted out gets no answer: null.
 */
export async function receive(
  channel: string,
  address: string,
  text: string,
): Promise<string | null> {
  const sender = SenderSchema.parse({ channel, address });
  const message = TextSchema.parse(text);

  const code = LINK.exec(message)?.[1];
  if (code) {
    if (await redeem(sender, code)) return LINKED;
    return (await optedOut(sender)) ? null : NOT_LINKED;
  }

  const row = await touch(sender);
  if (row.opted_out) return null;

  const tools = chatTools(webTools(await callerOf(row.person)));
  const stored = (await loadConversation(row.person, row.conversation)) ?? [];
  const question = marked(
    {
      id: generateId(),
      role: "user",
      parts: [{ type: "text", text: message }],
    },
    sender.channel,
  );
  // Checked as the web's are: one that isn't valid with these tools fails loudly.
  const usable = await checkMessages([...stored, question], tools);
  if (!("messages" in usable)) {
    throw new Error(
      `The conversation ${sender.channel} continues can't be used with its tools.`,
    );
  }
  const conversation = usable.messages;
  const turn = await prepare({
    model: modelFor("chat"),
    tools,
    messages: Promise.resolve(conversation),
    chatId: row.conversation,
    caller: row.person,
    owner: row.person,
  });
  const reply = await answer(turn);
  // A reply with nothing in it is no turn: nothing is saved.
  if (!reply.trim()) return reply;
  const saved = await saveConversation(row.person, row.conversation, [
    ...conversation,
    marked(
      {
        id: generateId(),
        role: "assistant",
        parts: [{ type: "text", text: reply }],
      },
      sender.channel,
    ),
  ]);
  // Another person holds the conversation's id: the guard kept their copy as it was.
  if (!saved) {
    console.warn(
      `A ${sender.channel} turn wasn't saved: its conversation belongs to someone else.`,
    );
  }
  return reply;
}
