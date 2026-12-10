import { safeValidateUIMessages } from "ai";

import { ChatModelError, chatModel, chatTools, streamChat } from "@/lib/chat";

import { MAX_BODY_BYTES, PostRequestSchema, type ErrorResponse } from "./types";

const headers = { "Cache-Control": "no-store" };

/** Seconds a chat may stream at most, 8 steps included. */
export const maxDuration = 60;

/**
 * Chat with WorkBot: POST /api/chat
 *
 * Takes `{ id, messages }`, the chat's id and its UI messages, as `useChat` sends them.
 * Answers a UI message stream: the model's reply, with the system prompt and the
 * registry's tools, for up to 8 steps (the terminal's 8 tool rounds). A bad body gets a
 * 400 that names the failure before any stream starts: a body over 200 KB, more than 50
 * messages, or messages that don't match their schemas. A 503 means the chat isn't
 * configured (provider, CHAT_MODEL or API key); the detail goes to the server log only.
 * A client that disconnects stops the model and the tools.
 */
export async function POST(request: Request) {
  // The declared length turns a large body away before it is read; the read text is
  // checked too, since the header can be missing or wrong.
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  const text = declared > MAX_BODY_BYTES ? null : await request.text();
  if (text === null || new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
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

  let model;
  try {
    model = chatModel();
  } catch (error) {
    if (!(error instanceof ChatModelError)) throw error;
    console.error(`/api/chat: ${error.message}`);
    return Response.json(
      {
        error: "The chat is not available right now.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 503, headers },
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
