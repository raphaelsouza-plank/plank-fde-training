import { z } from "zod";

import { MESSAGE_MAX_LENGTH, MESSAGE_MIN_LENGTH } from "@/lib/intake";
import { WorkRequestSchema } from "@/lib/request-model";

/** The most bytes a body may have: room for the longest message, escaped as JSON. */
export const MAX_BODY_BYTES = 64_000;

/** POST takes a message written in free form, such as an email. */
export const PostRequestSchema = z.object({
  message: z
    .string()
    .trim()
    .min(
      MESSAGE_MIN_LENGTH,
      `The message must be at least ${MESSAGE_MIN_LENGTH} characters.`,
    )
    .max(
      MESSAGE_MAX_LENGTH,
      `The message must be ${MESSAGE_MAX_LENGTH.toLocaleString("en-US")} characters or fewer.`,
    ),
});

/** The request it filed: like WorkRequestSchema, with createdAt as an ISO 8601 string. */
export const ApiWorkRequestSchema = WorkRequestSchema.extend({
  createdAt: z.iso.datetime(),
});
export const PostResponseSchema = z.object({ request: ApiWorkRequestSchema });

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

export type ApiWorkRequest = z.infer<typeof ApiWorkRequestSchema>;
export type PostRequest = z.infer<typeof PostRequestSchema>;
export type PostResponse = z.infer<typeof PostResponseSchema>;
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
