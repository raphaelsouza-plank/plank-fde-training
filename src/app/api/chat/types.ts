import { z } from "zod";

/**
 * The envelope of a chat request, as the AI SDK's `useChat` sends it: the chat's id and
 * its messages. The messages themselves are checked by `safeValidateUIMessages`, which
 * knows the shapes of the parts, tool parts included.
 */
export const PostRequestSchema = z.object({
  id: z.string().trim().min(1, "The chat needs an id."),
  messages: z.array(z.unknown()).min(1, "The chat needs at least one message."),
});

export type PostRequest = z.infer<typeof PostRequestSchema>;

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
