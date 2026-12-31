import { z } from "zod";

import { InboundFormSchema } from "@/lib/twilio";

/** POST takes Twilio's webhook form for a message sent to the customer's number. */
export const PostRequestSchema = InboundFormSchema;

/** A message taken answers 200 with this empty TwiML, Twilio's XML reply format. */
export const EMPTY_TWIML =
  '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';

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
