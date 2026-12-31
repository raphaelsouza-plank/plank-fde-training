import { z } from "zod";

import { StatusReportSchema } from "@/lib/outbound";

/** POST takes Twilio's status report on a message WorkBot sent. */
export const PostRequestSchema = StatusReportSchema;

/** A report recorded answers 204 with no body; one about no reply WorkBot has, 404. */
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
