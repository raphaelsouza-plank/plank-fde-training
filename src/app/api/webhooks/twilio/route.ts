import { inngest } from "@/inngest/client";
import { readSigned } from "@/lib/twilio";

import { EMPTY_TWIML, PostRequestSchema, type ErrorResponse } from "./types";

const headers = { "Cache-Control": "no-store" };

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
  if (!form) return unauthorized();

  const message = PostRequestSchema.safeParse(Object.fromEntries(form));
  if (!message.success) {
    return Response.json(
      {
        error: "Invalid message.",
        issues: message.error.issues as ErrorResponse["issues"],
      } satisfies ErrorResponse,
      { status: 400, headers },
    );
  }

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
      { status: 503, headers },
    );
  }
  return new Response(EMPTY_TWIML, {
    status: 200,
    headers: { ...headers, "Content-Type": "text/xml" },
  });
}

function unauthorized() {
  return Response.json(
    {
      error: "The request isn't signed by the Twilio account.",
      issues: [],
    } satisfies ErrorResponse,
    { status: 401, headers },
  );
}
