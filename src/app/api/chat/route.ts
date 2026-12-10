import { safeValidateUIMessages } from "ai";

import {
  ChatModelError,
  chatModel,
  chatTools,
  streamChat,
  unknownTools,
} from "@/lib/chat";
import {
  CHAT_REQUESTS_PER_HOUR,
  checkChatAccess,
  clientIp,
  takeChatRequest,
} from "@/lib/chat-access";

import { MAX_BODY_BYTES, PostRequestSchema, type ErrorResponse } from "./types";

const headers = { "Cache-Control": "no-store" };

/** Seconds a chat may stream at most, 8 steps included. */
export const maxDuration = 60;

/**
 * Chat with WorkBot: POST /api/chat
 *
 * Takes `{ id, messages }`, the chat's id and its UI messages, as `useChat` sends them,
 * from callers with `Authorization: Bearer <CHAT_API_SECRET>` (401 otherwise; without a
 * secret set, open in local development and 503 elsewhere), at most 10 served requests
 * an hour per client IP (429 with Retry-After; a request turned away isn't counted).
 * Answers a UI message stream: the model's reply, with the system prompt and the
 * registry's tools, for up to 8 steps (the terminal's 8 tool rounds). A bad body gets a
 * 400 that names the failure before any stream starts: a body over 200 KB, more than 50
 * messages, or messages that don't match their schemas. A 503 means the chat isn't
 * configured (provider, CHAT_MODEL or API key); the detail goes to the server log only.
 * A client that disconnects stops the model and the tools.
 */
export async function POST(request: Request) {
  const access = checkChatAccess(request.headers.get("Authorization"));
  if (access === "unauthorized") {
    return Response.json(
      {
        error: "Send the chat's secret as Authorization: Bearer <secret>.",
        issues: [],
      } satisfies ErrorResponse,
      {
        status: 401,
        headers: { ...headers, "WWW-Authenticate": 'Bearer realm="chat"' },
      },
    );
  }
  if (access === "unconfigured") {
    console.error(
      "/api/chat: CHAT_API_SECRET is not set; refusing outside development.",
    );
    return unavailable();
  }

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

  const tools = chatTools();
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
    model = chatModel();
  } catch (error) {
    if (!(error instanceof ChatModelError)) throw error;
    console.error(`/api/chat: ${error.message}`);
    return unavailable();
  }

  // Counted only now, so a request turned away above doesn't use up the caller's hour.
  let quota;
  try {
    quota = await takeChatRequest(clientIp(request.headers));
  } catch (error) {
    console.error(`/api/chat: the request limit can't be checked: ${error}`);
    return unavailable();
  }
  if (!quota.allowed) {
    return Response.json(
      {
        error: `At most ${CHAT_REQUESTS_PER_HOUR} chat requests an hour; try again later.`,
        issues: [],
      } satisfies ErrorResponse,
      {
        status: 429,
        headers: { ...headers, "Retry-After": String(quota.retryAfterSeconds) },
      },
    );
  }

  return streamChat({
    model,
    messages: messages.data,
    tools,
    headers,
    signal: request.signal,
  });
}

/** Characters of a request's tool name an error message repeats at most. */
const MAX_TOOL_NAME_LENGTH = 64;

/**
 * The request body as text, or null when it is over `max` bytes. A declared
 * Content-Length over `max` is refused before reading; otherwise the body is read as a
 * stream and abandoned as soon as it passes `max`, so a body without a length (chunked)
 * is never buffered whole.
 */
async function readBody(request: Request, max: number): Promise<string | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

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
