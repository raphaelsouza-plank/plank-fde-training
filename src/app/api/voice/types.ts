import { z } from "zod";

import { ApiWorkRequestSchema } from "@/app/api/intake/types";
import { SAY_MAX_LENGTH } from "@/lib/voice";

/** The most bytes a body may have: room for the longest call, escaped as JSON. */
export const MAX_BODY_BYTES = 64_000;

/** The most turns a call sends, and the longest one, in characters. */
export const MAX_TURNS = 20;
export const TURN_MAX_LENGTH = 2_000;

/** One line of the call, from the caller or from WorkBot. */
export const TurnSchema = z.object({
  speaker: z.enum(["caller", "workbot"]),
  text: z
    .string()
    .trim()
    .min(1, "A turn needs words.")
    .max(
      TURN_MAX_LENGTH,
      `A turn must be ${TURN_MAX_LENGTH.toLocaleString("en-US")} characters or fewer.`,
    ),
});

/** POST takes the call so far, which ends with the caller's latest words. */
export const PostRequestSchema = z.object({
  turns: z
    .array(TurnSchema)
    .min(1, "Send at least the caller's first words.")
    .max(MAX_TURNS, `A call can have at most ${MAX_TURNS} turns.`)
    .refine((turns) => turns.at(-1)?.speaker === "caller", {
      message: "The last turn must be the caller's.",
    }),
});

/**
 * WorkBot's next line, at most 300 characters (the filing line, with a title of at most
 * 120, fits too); `request` is the request it filed, once `done`.
 */
export const PostResponseSchema = z.object({
  say: z.string().max(SAY_MAX_LENGTH),
  done: z.boolean(),
  request: ApiWorkRequestSchema.nullable(),
});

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

export type PostRequest = z.infer<typeof PostRequestSchema>;
export type PostResponse = z.infer<typeof PostResponseSchema>;
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
