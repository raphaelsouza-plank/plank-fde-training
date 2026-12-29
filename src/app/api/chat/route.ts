import { safeValidateUIMessages, type UIMessage } from "ai";
import { after } from "next/server";

import { replacements } from "@/lib/cache";
import { userOf } from "@/lib/auth";
import { chatTools, streamChat, unknownTools, webTools } from "@/lib/chat";
import {
  CHAT_BURST,
  CHAT_REQUESTS_PER_HOUR,
  clientIp,
  countChatBurst,
  peekChatBurst,
  takeChatRequest,
} from "@/lib/chat-access";
import { chatSummary, keepChatSummary } from "@/lib/chat-summary";
import { compact } from "@/lib/context";
import { readBody } from "@/lib/http";
import { chatMemoryNote, memoryOwner, rememberExchange } from "@/lib/memory";
import { promptOf, SYSTEM_PROMPT_NAME } from "@/lib/prompts";
import { ModelError, modelFor } from "@/lib/routing";
import { SYSTEM_PROMPT } from "@/lib/system-prompt";
import { visitorId, visitorCaller } from "@/lib/visitor";
import { withTrace } from "@/lib/tracing";

import { MAX_BODY_BYTES, PostRequestSchema, type ErrorResponse } from "./types";

const headers = { "Cache-Control": "no-store" };

/** A bearer that claims to be a WorkBot key (`wbk_…`). */
const WORKBOT_BEARER = /^Bearer wbk_/;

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
  if (
    !user &&
    WORKBOT_BEARER.test(request.headers.get("authorization") ?? "")
  ) {
    return Response.json(
      {
        error: "That key doesn't sign anyone in: send a valid key, or none.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 401, headers: { ...headers, "WWW-Authenticate": "Bearer" } },
    );
  }
  // Whose memory, summaries and notes this chat reads and keeps, if anyone's.
  const owner = memoryOwner(user, visitor);
  const tools = chatTools(
    webTools(user && { role: user.role, noteOwner: memoryOwner(user) }),
  );
  const messages = await safeValidateUIMessages({
    messages: input.data.messages,
    tools,
  });
  if (!messages.success) {
    // The SDK's message can quote the input; it goes to the server log, not the caller.
    console.warn(`/api/chat: invalid messages: ${messages.error.message}`);
    return invalid([
      {
        code: "invalid_messages",
        message: "The messages are not valid UI messages.",
        path: ["messages"],
      },
    ]);
  }

  const unknown = unknownTools(messages.data, tools);
  if (unknown.length > 0) {
    return invalid([
      {
        code: "unknown_tool",
        // Names come from the request: cut short, so a huge one can't swell the answer.
        message: `The web chat has no tool named ${unknown
          .map((name) => name.slice(0, MAX_TOOL_NAME_LENGTH))
          .join(", ")}.`,
        path: ["messages"],
      },
    ]);
  }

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

  // Read together before the reply, and kept for the whole chat, so its system prompt
  // never changes mid-conversation: the system prompt's version for this caller (an A/B
  // split set at /admin/prompts) and, with a visitor id, the memory note the chat started
  // with. Going on without either would change the chat's instructions mid-chat, so a
  // failure is a 503. No visitor id (an API call without the cookie): no
  // memory read or kept.
  const caller = await visitorCaller();
  const unreadable = (what: string) => (error: unknown) => {
    console.error(`/api/chat: ${what} can't be read: ${error}`);
    return null;
  };
  const [prompt, note] = await Promise.all([
    promptOf(SYSTEM_PROMPT_NAME, caller, SYSTEM_PROMPT, input.data.id).catch(
      unreadable("the system prompt"),
    ),
    owner
      ? chatMemoryNote(owner, input.data.id).catch(
          unreadable("the chat's memory note"),
        )
      : "",
  ]);
  if (prompt === null || note === null) return unavailable();

  // Every model call from here, the reply's and its side calls', is traced under the
  // prompt's version, as workbot/system@2.
  return withTrace({ caller, name: "chat", prompt: prompt.label }, async () => {
    after(replacements);
    let finished: (reply: UIMessage | null) => void = () => {};
    if (owner) {
      const reply = new Promise<UIMessage | null>((resolve) => {
        finished = resolve;
      });
      // A client that leaves before the end: nothing to remember.
      request.signal.addEventListener("abort", () => finished(null));
      // Runs once the response has gone out, so remembering adds nothing to the reply's
      // time; the next conversation sees what it keeps, this one doesn't.
      after(async () => {
        const message = await reply;
        // No reply (the client left, or no model answered): nothing to remember.
        if (!message || !textOf(message)) return;
        try {
          await rememberExchange({
            visitor: owner,
            model: modelFor("extract"),
            exchange: {
              user: textOf(messages.data.findLast((m) => m.role === "user")),
              assistant: textOf(message),
            },
          });
        } catch (error) {
          console.error(`/api/chat: the memories can't be updated: ${error}`);
        }
      });
    }

    // A long chat: the first message and the newest that fit, and a summary of the rest
    // from the small model, building on the chat's last summary (kept only with a
    // visitor id, for that visitor). Within budget, the messages go as they came.
    const history = await compact(messages.data, () => modelFor("summarize"), {
      previous: owner ? chatSummary(owner, input.data.id) : undefined,
      onError: (error) =>
        console.error(
          `/api/chat: the conversation can't be summarized: ${error}`,
        ),
    });
    if (owner && history.summary) {
      keepChatSummary(owner, input.data.id, history.summary);
    }

    return streamChat({
      model,
      system: prompt.text,
      messages: history.messages,
      summary: history.summary?.text ?? null,
      tools,
      memoryNote: note,
      onEnd: (message, aborted) => finished(aborted ? null : message),
      headers,
      signal: request.signal,
    });
  });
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
