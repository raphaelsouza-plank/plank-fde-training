import { z } from "zod";

/**
 * POST takes Slack's Events API request, a JSON body signed with the app's signing
 * secret (X-Slack-Signature over X-Slack-Request-Timestamp and the raw body), which
 * the Chat SDK's Slack adapter checks and reads: a URL check (`url_verification`) is
 * answered with its challenge, an event with 200 while the bot answers it.
 */
export const UrlCheckResponseSchema = z.object({ challenge: z.string() });

export const ErrorResponseSchema = z.object({
  error: z.string(),
  issues: z.array(z.unknown()),
});

export type UrlCheckResponse = z.infer<typeof UrlCheckResponseSchema>;
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
