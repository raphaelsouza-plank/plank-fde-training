import { z } from "zod";

import { IssueEventSchema } from "@/lib/github-webhook";

/**
 * The most bytes a delivery may have: an issues event carries the issue (its body at
 * most 65,536 characters) and the repository, well under 1 MB.
 */
export const MAX_BODY_BYTES = 1_000_000;

/** POST takes GitHub's issues event, as the copy reads it. */
export const PostRequestSchema = IssueEventSchema;

/** A delivery taken, applied or ignored, answers 204 with no body. */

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
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
