import { type UIMessage } from "ai";
import { after } from "next/server";

import { replacements } from "@/lib/cache";
import { claimsKey, userOf } from "@/lib/auth";
import { prepare, stream, TurnUnavailable } from "@/lib/assistant";
import { chatTools, checkMessages, webTools } from "@/lib/chat";
import {
  CHAT_BURST,
  CHAT_REQUESTS_PER_HOUR,
  clientIp,
  countChatBurst,
  peekChatBurst,
  takeChatRequest,
} from "@/lib/chat-access";
import { readBody } from "@/lib/http";
import { marked } from "@/lib/channel-names";
import { loadConversation, merge, saveConversation } from "@/lib/history";
import { memoryOwner, rememberExchange } from "@/lib/memory";
import { ModelError, modelFor } from "@/lib/routing";
import { visitorId, visitorCaller } from "@/lib/visitor";
import { withTrace } from "@/lib/tracing";

import {
  GetRequestSchema,
  MAX_BODY_BYTES,
  OPENED_MESSAGES,
  PostRequestSchema,
  type ErrorResponse,
  type GetResponse,
} from "./types";

const headers = { "Cache-Control": "no-store" };

/** Seconds a chat may stream at most, 8 steps included. */
export const maxDuration = 60;

/**
 * Chat with WorkBot: POST /api/chat
 *
 * Takes `{ id, messages }`, the chat's id and its UI messages, as `useChat` sends them,
 * from any caller, signed in or not (the public chat): at most 10 served requests an hour per client
 * IP, and at most 20 in 5 minutes per browser, keyed by the visitor
 * cookie, else the IP, checked first (each a 429 with Retry-After; a request turned away
 * isn't counted).
 * Answers a UI message stream: the model's reply, with the system prompt and the
 * registry's tools, for up to 8 steps (the terminal's 8 tool rounds). A bad body gets a
 * 400 that names the failure before any stream starts: a body over 200 KB, more than 50
 * messages, or messages that don't match their schemas. A 503 means the chat isn't
 * configured (no API key for its routes); the detail goes to the server log only.
 * A client that disconnects stops the model and the tools.
 *
 * The system prompt is the version of `workbot/system` the caller gets
 * (`promptOf`, split at /admin/prompts), pinned for the chat's id, and the reply's calls
 * are traced under its label, as workbot/system@2; a 503 when it can't be read.
 *
 * The tools are the ones the caller's role reaches (`webTools`), the role read from their
 * key or session cookie on the server (`userOf`), never from the body: someone who isn't
 * signed in gets the public's. A signed-in caller's memory and notes follow their
 * account; a visitor's follow their browser.
 *
 * With a person (the signed-in user, else the browser's visitor cookie), the turn
 * answers the conversation the server keeps for the chat (`src/lib/history.ts`), turns
 * taken on another channel included, followed by each message the browser sent that the
 * server doesn't have yet; once the reply has gone out, the whole conversation is saved
 * again with it, each message marked with its channel. A failed turn saves nothing, and
 * the save changes only a conversation whose stored person is the caller. The turn itself
 * is `prepare`'s (`src/lib/assistant.ts`), the same one every channel takes.
 *
 * With a memory owner (the signed-in person, else the browser's visitor cookie), the
 * reply knows what earlier conversations taught WorkBot about the person, as it stood when this chat began (the note never
 * changes mid-chat), and once the reply has gone out, the provider's small model picks
 * up to 3 new facts from the question and the reply to keep. Without one, such as a
 * curl, nothing is read or kept.
 */
export async function POST(request: Request) {
  const text = await readBody(request, MAX_BODY_BYTES);
  if (text === null) {
    return invalid([
      {
        code: "too_big",
        message: `The body can be at most ${MAX_BODY_BYTES / 1_000} KB.`,
        path: [],
      },
    ]);
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return invalid([
      { code: "invalid_json", message: "Body must be valid JSON.", path: [] },
    ]);
  }

  const input = PostRequestSchema.safeParse(body);
  if (!input.success) return invalid(input.error.issues);

  let user, visitor;
  try {
    [user, visitor] = await Promise.all([userOf(request.headers), visitorId()]);
  } catch (error) {
    console.error(`/api/chat: the caller can't be looked up: ${error}`);
    return unavailable();
  }
  // A WorkBot key that signs no one in (mistyped, unknown or revoked) is refused, not
  // served as the public, so its owner finds out. Any other Authorization header, such as
  // the retired shared secret, is still ignored (D5).
  if (!user && claimsKey(request.headers)) return unauthorized();
  // Whose memory, summaries and notes this chat reads and keeps, if anyone's.
  const owner = memoryOwner(user, visitor);
  const tools = chatTools(
    webTools(user && { role: user.role, noteOwner: memoryOwner(user) }),
  );
  const checked = await checkMessages(input.data.messages, tools);
  if ("invalid" in checked) {
    // The SDK's message can quote the input; it goes to the server log, not the caller.
    console.warn(`/api/chat: invalid messages: ${checked.invalid}`);
    return invalid([
      {
        code: "invalid_messages",
        message: "The messages are not valid UI messages.",
        path: ["messages"],
      },
    ]);
  }
  if ("unknown" in checked) {
    return invalid([
      {
        code: "unknown_tool",
        // Names come from the request: cut short, so a huge one can't swell the answer.
        message: `The web chat has no tool named ${checked.unknown
          .map((name) => name.slice(0, MAX_TOOL_NAME_LENGTH))
          .join(", ")}.`,
        path: ["messages"],
      },
    ]);
  }
  const browser = checked.messages;

  let model;
  try {
    model = modelFor("chat");
  } catch (error) {
    if (!(error instanceof ModelError)) throw error;
    console.error(`/api/chat: ${error.message}`);
    return unavailable();
  }

  // A burst from one browser is turned away first, in memory; then the hourly budget
  // per IP, in the database. Both count only a request that passes both, so a request
  // turned away above, or by either limit, uses up neither.
  const tooMany = (error: string, retryAfterSeconds: number) =>
    Response.json({ error, issues: [] } satisfies ErrorResponse, {
      status: 429,
      headers: { ...headers, "Retry-After": String(retryAfterSeconds) },
    });
  const ip = clientIp(request.headers);
  const room = peekChatBurst(visitor, ip);
  if (!room.allowed) {
    return tooMany(
      `Too many messages: at most ${CHAT_BURST.limit} in ${CHAT_BURST.per / 60_000} minutes. Try again in ${room.retryAfterSeconds} seconds.`,
      room.retryAfterSeconds,
    );
  }
  let quota;
  try {
    quota = await takeChatRequest(ip);
  } catch (error) {
    console.error(`/api/chat: the request limit can't be checked: ${error}`);
    return unavailable();
  }
  if (!quota.allowed) {
    return tooMany(
      `At most ${CHAT_REQUESTS_PER_HOUR} chats and views an hour; try again later.`,
      quota.retryAfterSeconds,
    );
  }
  countChatBurst(visitor, ip);

  // The conversation the turn answers, read beside the prompt and the note: with a
  // person, the server's copy when there is one, checked as the browser's messages are,
  // then each browser message it doesn't have (a turn whose save hasn't landed), so
  // turns taken on another channel are part of the answer; without one, the browser's.
  const conversation = (async () => {
    const stored = owner ? await loadConversation(owner, input.data.id) : null;
    if (!stored) return browser;
    // Checked as the browser's are: one that isn't valid for this caller isn't used.
    const usable = await checkMessages(stored, tools);
    if (!("messages" in usable)) {
      console.error(
        "/api/chat: the stored conversation isn't usable by this caller; the browser's stands.",
      );
      return browser;
    }
    return merge(
      usable.messages,
      browser,
      input.data.trigger === "regenerate-message",
    );
  })();
  // prepare handles its failure; until then, it mustn't count as unhandled.
  conversation.catch(() => undefined);
  const caller = await visitorCaller();

  // The system prompt's version for this caller (an A/B split set at /admin/prompts),
  // the person's memory note as the chat began, and the conversation trimmed to the
  // budget (`prepare`); a prompt or note that can't be read is a 503.
  let turn;
  try {
    turn = await prepare({
      model,
      tools,
      messages: conversation,
      chatId: input.data.id,
      caller,
      owner,
    });
  } catch (error) {
    if (!(error instanceof TurnUnavailable)) throw error;
    return unavailable();
  }

  // Every model call from here, the reply's and its side calls', is traced under the
  // prompt's version, as workbot/system@2.
  return withTrace({ caller, name: "chat", prompt: turn.label }, async () => {
    after(replacements);
    let finished: (reply: UIMessage | null) => void = () => {};
    if (owner) {
      const reply = new Promise<UIMessage | null>((resolve) => {
        finished = resolve;
      });
      // A client that leaves before the end: nothing to keep.
      request.signal.addEventListener("abort", () => finished(null));
      // Runs once the response has gone out, so keeping adds nothing to the reply's
      // time: the conversation with its reply, then what the exchange taught WorkBot.
      after(async () => {
        const [message, whole] = await Promise.all([reply, conversation]);
        // No reply (the client left, or no model answered): a failed turn saves nothing.
        if (!message || !textOf(message)) return;
        // The conversation with its reply, and what the exchange taught WorkBot: neither
        // waits for the other, and each failure is logged on its own.
        await Promise.all([
          saveConversation(owner, input.data.id, [
            ...whole.map((each) => marked(each, "web")),
            marked(message, "web"),
          ])
            .then((saved) => {
              // Another person holds this id: the guard kept their copy as it was.
              if (!saved) {
                console.warn(
                  "/api/chat: the conversation wasn't saved: its id belongs to someone else.",
                );
              }
            })
            .catch((error) =>
              console.error(
                `/api/chat: the conversation can't be saved: ${error}`,
              ),
            ),
          rememberExchange({
            visitor: owner,
            model: modelFor("extract"),
            exchange: {
              user: textOf(whole.findLast((m) => m.role === "user")),
              assistant: textOf(message),
            },
          }).catch((error) =>
            console.error(`/api/chat: the memories can't be updated: ${error}`),
          ),
        ]);
      });
    }

    return stream(turn, {
      onEnd: (message, aborted) => finished(aborted ? null : message),
      headers,
      signal: request.signal,
    });
  });
}

/**
 * The server's copy of a chat: GET /api/chat?id=<chat id>
 *
 * Answers `{ messages }`, the newest OPENED_MESSAGES of the conversation as every channel
 * left it, each with the channel it came by, for the chat page to open (fewer than
 * MAX_MESSAGES, so the chat can send them back with a new question). Only the conversation's person gets
 * it, the person read on the server (the signed-in user, else the browser's visitor
 * cookie): someone else's id, an unknown one, or a caller with no person all get a 404,
 * so an id never shows whether it exists. A WorkBot key that signs no one in is a 401.
 */
export async function GET(request: Request) {
  const input = GetRequestSchema.safeParse({
    id: new URL(request.url).searchParams.get("id") ?? "",
  });
  if (!input.success) return invalid(input.error.issues);
  let messages;
  try {
    const [user, visitor] = await Promise.all([
      userOf(request.headers),
      visitorId(),
    ]);
    if (!user && claimsKey(request.headers)) return unauthorized();
    const owner = memoryOwner(user, visitor);
    messages = owner ? await loadConversation(owner, input.data.id) : null;
  } catch (error) {
    console.error(`/api/chat: the conversation can't be read: ${error}`);
    return unavailable();
  }
  if (!messages) {
    return Response.json(
      { error: "No such conversation.", issues: [] } satisfies ErrorResponse,
      { status: 404, headers },
    );
  }
  return Response.json(
    { messages: messages.slice(-OPENED_MESSAGES) } as GetResponse,
    { headers },
  );
}

/** A message's text, its text parts joined. */
function textOf(message: UIMessage | undefined): string {
  return (message?.parts ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

/** Characters of a request's tool name an error message repeats at most. */
const MAX_TOOL_NAME_LENGTH = 64;

/** 503: the chat isn't configured or its database is down; the detail is in the log. */
function unauthorized() {
  return Response.json(
    {
      error: "That key doesn't sign anyone in: send a valid key, or none.",
      issues: [],
    } satisfies ErrorResponse,
    { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } },
  );
}

function unavailable() {
  return Response.json(
    {
      error: "The chat is not available right now.",
      issues: [],
    } satisfies ErrorResponse,
    { status: 503, headers },
  );
}

function invalid(
  issues: { code: string; message: string; path: PropertyKey[] }[],
) {
  return Response.json(
    {
      error: "Invalid request",
      issues: issues as ErrorResponse["issues"],
    } satisfies ErrorResponse,
    { status: 400, headers },
  );
}
