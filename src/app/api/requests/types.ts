import { z } from "zod";

import { NewRequestSchema, WorkRequestSchema } from "@/lib/request-model";

/** A request as JSON: like WorkRequestSchema, with createdAt as an ISO 8601 string. */
export const ApiWorkRequestSchema = WorkRequestSchema.extend({
  createdAt: z.iso.datetime(),
});

/** GET takes no query parameters; unknown ones are ignored. */
export const GetRequestSchema = z.object({});
export const GetResponseSchema = z.object({
  requests: z.array(ApiWorkRequestSchema),
});

/** The largest POST body read, in bytes; a bigger one is refused before it is buffered. */
export const MAX_BODY_BYTES = 16_000;

/** POST takes the same fields as the intake form, validated by the same schema. */
export const PostRequestSchema = NewRequestSchema;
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
export type GetRequest = z.infer<typeof GetRequestSchema>;
export type GetResponse = z.infer<typeof GetResponseSchema>;
export type PostRequest = z.infer<typeof PostRequestSchema>;
export type PostResponse = z.infer<typeof PostResponseSchema>;
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
