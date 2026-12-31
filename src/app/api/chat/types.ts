import { z } from "zod";

import { StoredMessagesSchema } from "@/lib/history";

/** Messages in one chat request at most. */
export const MAX_MESSAGES = 50;

/** The request body's size at most, in bytes. */
export const MAX_BODY_BYTES = 200_000;

/**
 * The envelope of a chat request, as the AI SDK's `useChat` sends it: the chat's id and
 * its messages. The messages themselves are checked by `safeValidateUIMessages`, which
 * knows the shapes of the parts, tool parts included.
 */
/** A chat's id: the key its conversation is kept under, so it is bounded. */
export const ChatIdSchema = z
  .string()
  .trim()
  .min(1, "The chat needs an id.")
  .max(200)
  // Postgres text can't hold a NUL: refused here, not a 503 at the database.
  .refine((id) => !id.includes("\u0000"), "The chat id can't contain NUL.");

export const PostRequestSchema = z.object({
  id: ChatIdSchema,
  /** useChat's: a regenerate replaces the reply the browser dropped (`merge`). */
  trigger: z.enum(["submit-message", "regenerate-message"]).optional(),
  messages: z
    .array(z.unknown())
    .min(1, "The chat needs at least one message.")
    .max(MAX_MESSAGES, `The chat can send at most ${MAX_MESSAGES} messages.`),
});

export type PostRequest = z.infer<typeof PostRequestSchema>;

/** GET /api/chat?id=…: the conversation the server keeps for that chat. */
export const GetRequestSchema = z.object({
  id: ChatIdSchema,
});

/** The newest messages GET gives, so a conversation opened and sent stays under MAX_MESSAGES. */
export const OPENED_MESSAGES = 40;

/**
 * The server's copy of the caller's conversation: its newest OPENED_MESSAGES UI
 * messages, each with the channel it came by in its metadata.
 */
export const GetResponseSchema = z.object({ messages: StoredMessagesSchema });

export type GetResponse = z.infer<typeof GetResponseSchema>;

/** The body of a 400 (invalid request) or 503 (the chat can't run). */
export const ErrorResponseSchema = z.object({
  error: z.string(),
  issues: z.array(
    z.looseObject({
      code: z.string(),
      message: z.string(),
      path: z.array(z.union([z.string(), z.number()])),
    }),
  ),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
