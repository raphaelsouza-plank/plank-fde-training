import { safeValidateUIMessages } from "ai";

import { ChatModelError, chatModel, chatTools, streamChat } from "@/lib/chat";

import { PostRequestSchema, type ErrorResponse } from "./types";

const headers = { "Cache-Control": "no-store" };

/**
 * Chat with WorkBot: POST /api/chat
 *
 * Takes `{ id, messages }`, the chat's id and its UI messages, as `useChat` sends them.
 * Answers a UI message stream: the model's reply, with the system prompt and the
 * registry's tools, for up to 8 steps (the terminal's 8 tool rounds). A bad body gets a
 * 400 that names the failure before any stream starts; a 503 means the configured
 * provider or CHAT_MODEL can't serve the web chat.
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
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
    return invalid([
      {
        code: "invalid_messages",
        message: messages.error.message,
        path: ["messages"],
      },
    ]);
  }

  let model;
  try {
    model = chatModel();
  } catch (error) {
    if (!(error instanceof ChatModelError)) throw error;
    return Response.json(
      { error: error.message, issues: [] } satisfies ErrorResponse,
      { status: 503, headers },
    );
  }

  return streamChat({ model, messages: messages.data, tools, headers });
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
