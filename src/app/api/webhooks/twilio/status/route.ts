import { invalid, NO_STORE } from "@/lib/api-lock";
import { recordStatus } from "@/lib/outbound";
import { readSigned, unsigned } from "@/lib/twilio";

import { PostRequestSchema, type ErrorResponse } from "./types";

/**
 * Twilio's word on each message WorkBot sent: POST /api/webhooks/twilio/status
 *
 * Twilio calls it as each reply moves (queued, sent, delivered, read, undelivered,
 * failed), because each send names it as the status callback. 401 unless the form is
 * signed as on /api/webhooks/twilio (`readSigned`); 400 with the issues when it isn't a
 * status report. A report is recorded on its reply (`recordStatus`), unless a further
 * status already is: 204. 404 when no reply has its id (one that arrives before the
 * id is stored, the moment after a send, included), which Twilio's debugger shows. 503
 * when the database can't be reached.
 */
export async function POST(request: Request) {
  const form = await readSigned(request);
  if (!form) return unsigned();

  const report = PostRequestSchema.safeParse(Object.fromEntries(form));
  if (!report.success) return invalid(report.error.issues);

  let recorded: boolean;
  try {
    recorded = await recordStatus(report.data);
  } catch (error) {
    console.error(`/api/webhooks/twilio/status: can't be recorded: ${error}`);
    return Response.json(
      {
        error: "The status can't be recorded right now.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 503, headers: NO_STORE },
    );
  }
  if (!recorded) {
    // Twilio's id isn't stored yet (the moment after a send), or names no reply.
    return Response.json(
      {
        error: "No reply has that message id.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 404, headers: NO_STORE },
    );
  }
  return new Response(null, { status: 204, headers: NO_STORE });
}
