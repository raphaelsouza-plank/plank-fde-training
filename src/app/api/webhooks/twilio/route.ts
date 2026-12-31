import { inngest } from "@/inngest/client";
import { invalid, NO_STORE } from "@/lib/api-lock";
import { readSigned, unsigned } from "@/lib/twilio";

import { EMPTY_TWIML, PostRequestSchema, type ErrorResponse } from "./types";

/**
 * Twilio's webhook for messages to the customer's number: POST /api/webhooks/twilio
 *
 * Takes Twilio's form for an SMS or a WhatsApp message. 401 unless X-Twilio-Signature
 * matches the form over the public URL (APP_URL), under the account's auth token
 * (`readSigned`), before anything is parsed: an unsigned or altered request, or any
 * without an account or APP_URL to check it by, does nothing. 400 with the issues when
 * the form isn't a message with text. A message taken goes to the channel-reply
 * workflow (src/inngest/channel-reply.ts) under Twilio's id of it, so a redelivery is
 * the same run, and is answered at once with empty TwiML: the reply goes out on its
 * own. 503 when the workflow can't be reached.
 */
export async function POST(request: Request) {
  const form = await readSigned(request);
  if (!form) return unsigned();

  const message = PostRequestSchema.safeParse(Object.fromEntries(form));
  if (!message.success) return invalid(message.error.issues);

  try {
    await inngest.send({
      id: message.data.id,
      name: "channel/received",
      data: message.data,
    });
  } catch (error) {
    console.error(
      `/api/webhooks/twilio: the message can't be queued: ${error}`,
    );
    return Response.json(
      {
        error: "The message can't be taken right now.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 503, headers: NO_STORE },
    );
  }
  return new Response(EMPTY_TWIML, {
    status: 200,
    headers: { ...NO_STORE, "Content-Type": "text/xml" },
  });
}
