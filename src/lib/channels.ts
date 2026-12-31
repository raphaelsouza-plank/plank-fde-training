import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { generateId, type UIMessage } from "ai";
import { z } from "zod";

import { answer, prepare } from "./assistant.ts";
import { getUser } from "./auth.ts";
import {
  LINK_CODE_MINUTES,
  marked,
  MessageTextSchema,
} from "./channel-names.ts";
import { chatTools, checkMessages, webTools } from "./chat.ts";
import { query } from "./db.ts";
import { loadConversation, saveConversation } from "./history.ts";
import { userIdOf } from "./memory.ts";
import { modelFor } from "./routing.ts";
import { PhoneSchema } from "./settings.ts";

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
 * STOP, UNSUBSCRIBE, CANCEL, END or QUIT silences the address it came from, and only
 * that one, until it sends START.
 *
 * `receive` is the one way in: SMS and WhatsApp reach it through Twilio's webhook and
 * the channel-reply workflow (src/inngest/channel-reply.ts).
 */

/** The code's characters: no look-alikes (no 0, O, 1 or I). 32 of them, 5 bits each. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/** A code's length: 8 characters, 40 bits. */
const CODE_LENGTH = 8;
/** How long a code links. */
const CODE_TTL_MS = LINK_CODE_MINUTES * 60 * 1000;

/**
 * A message a sender links with: `link`, then a code's 8 characters from CODE_ALPHABET
 * (any case), nothing else. Anything else, "link dashboard" included, is a question.
 */
const LINK = new RegExp(
  `^\\s*link\\s+([${CODE_ALPHABET}]{${CODE_LENGTH}})\\s*$`,
  "i",
);

/** A message that silences its address, and the one that ends the silence. */
const STOP = /^\s*(stop|unsubscribe|cancel|end|quit)\s*$/i;
const START = /^\s*start\s*$/i;

/**
 * Whether answering `text` costs a turn of the model: anything but STOP and its kin,
 * START and `link <code>`, which are answered without one and always get through.
 */
export function costsATurn(text: string): boolean {
  return !(STOP.test(text) || START.test(text) || LINK.test(text));
}

/** A sender: a channel other than the web, and an address in that channel's form. */
export const SenderSchema = z.discriminatedUnion("channel", [
  z.object({
    channel: z.enum(["sms", "whatsapp", "imessage"]),
    address: PhoneSchema,
  }),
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

/** The person a sender is until it links: its own, `<channel>:<address>`. */
const ownPerson = (sender: Sender) => `${sender.channel}:${sender.address}`;

/**
 * The sender's row, its last write set to now, and its silence set to `optedOut` when
 * that is given (STOP, START). A sender seen for the first time gets one: a person of
 * their own (`ownPerson`) and a new conversation, a random id no one else can name.
 */
async function touch(sender: Sender, optedOut?: boolean): Promise<Row> {
  const [row] = await query<Row>(
    `INSERT INTO channels (channel, address, person, conversation, opted_out)
     VALUES ($1, $2, $3, $4, coalesce($5::boolean, false))
     ON CONFLICT (tenant, channel, address) DO UPDATE
       SET last_seen = now(),
           opted_out = coalesce($5::boolean, channels.opted_out)
     RETURNING person, conversation, opted_out`,
    [
      sender.channel,
      sender.address,
      ownPerson(sender),
      crypto.randomUUID(),
      optedOut ?? null,
    ],
  );
  return row!;
}

/** The sender's row, or null when it has none. */
async function find(sender: Sender): Promise<Row | null> {
  const [row] = await query<Row>(
    `SELECT person, conversation, opted_out FROM channels
     WHERE channel = $1 AND address = $2`,
    [sender.channel, sender.address],
  );
  return row ?? null;
}

/**
 * Who the tools run for: a WorkBot user's role when `person` is one (`user:<id>`, as
 * `memoryOwner` names them), else no one, the tools for customers.
 */
async function callerOf(person: string) {
  const id = userIdOf(person);
  const user = id ? await getUser(id).catch(() => null) : null;
  return user ? { role: user.role, noteOwner: person } : null;
}

/** What a linked sender is told. */
export const LINKED =
  "Linked: this conversation continues the one you started.";
/** What a sender linked in a Slack thread is told: each thread is a conversation. */
export const THREAD_LINKED =
  "Linked: in Slack I answer you as your own account, with your role and your memory.";
/** What a sender who sends START is told. */
export const OPTED_IN = "You'll get replies again. Send STOP to stop them.";
/** What a sender of a wrong, used or expired code is told. */
export const NOT_LINKED =
  "That code didn't link anything: it is wrong, used or past its 10 minutes. Make a new one and send it again.";

/**
 * What `receive` answers: the reply, the person the address belongs to, and whether it
 * is a turn of their conversation (not the answer to START or `link <code>`).
 */
export type Answer = {
  reply: string;
  person: string;
  turn: boolean;
  /** The tools the reply used, each named once in the order first used. */
  tools: string[];
};

/**
 * The conversation a Slack thread is for `person`: its own, named after the thread and
 * the person, so two people in one thread each keep theirs with their own role.
 */
export function threadConversation(thread: string, person: string): string {
  const hash = createHash("sha256").update(`${thread}\n${person}`);
  return `thread-${hash.digest("hex").slice(0, 32)}`;
}

/**
 * Answers a message from `channel` and `address`, which are checked first: anything
 * else throws. STOP and its kin silence the address (no answer) and START ends that
 * (OPTED_IN). `link <code>` links the address (LINKED, or NOT_LINKED when the code
 * doesn't); any other message is a turn of the sender's conversation, as the person
 * behind the address, with the tools their role reaches, and the reply is saved with
 * the question once it is whole. An address that opted out gets no answer: null.
 *
 * With `thread` (a Slack thread's id), the turn continues that thread's conversation
 * (`threadConversation`) instead of the address's, and STOP and START are questions
 * like any other: they are SMS's and WhatsApp's rules, not Slack's.
 */
export async function receive(
  channel: string,
  address: string,
  text: string,
  thread?: string,
): Promise<Answer | null> {
  const sender = SenderSchema.parse({ channel, address });
  const message = MessageTextSchema.parse(text);

  const stop = !thread && STOP.test(message);
  if (stop || (!thread && START.test(message))) {
    const row = await touch(sender, stop);
    return stop
      ? null
      : { reply: OPTED_IN, person: row.person, turn: false, tools: [] };
  }

  const code = LINK.exec(message)?.[1];
  if (code) {
    const linked = await redeem(sender, code);
    if (linked) {
      return {
        reply: thread ? THREAD_LINKED : LINKED,
        person: linked.person,
        turn: false,
        tools: [],
      };
    }
    const row = await find(sender);
    if (row?.opted_out) return null;
    return {
      reply: NOT_LINKED,
      person: row?.person ?? ownPerson(sender),
      turn: false,
      tools: [],
    };
  }

  const row = await touch(sender);
  if (row.opted_out) return null;
  const chat = thread
    ? threadConversation(thread, row.person)
    : row.conversation;

  const [caller, stored] = await Promise.all([
    callerOf(row.person),
    loadConversation(row.person, chat),
  ]);
  const tools = chatTools(webTools(caller));
  const question = marked(
    {
      id: generateId(),
      role: "user",
      parts: [{ type: "text", text: message }],
    },
    sender.channel,
  );
  // Checked as the web's are: one that isn't valid with these tools fails loudly.
  const usable = await checkMessages([...(stored ?? []), question], tools);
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
    chatId: chat,
    caller: row.person,
    owner: row.person,
  });
  const { text: reply, tools: used } = await answer(turn);
  const done = { reply, person: row.person, turn: true, tools: used };
  // A reply with nothing in it is no turn: nothing is saved.
  if (!reply.trim()) return done;
  const saved = await saveConversation(row.person, chat, [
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
  return done;
}
