import { recordStatus } from "@/lib/outbound";
import { readSigned } from "@/lib/twilio";

import { PostRequestSchema, type ErrorResponse } from "./types";

const headers = { "Cache-Control": "no-store" };

/**
 * Twilio's word on each message WorkBot sent: POST /api/webhooks/twilio/status
 *
 * Twilio calls it as each reply moves (queued, sent, delivered, read, undelivered,
 * failed), because each send names it as the status callback. 401 unless the form is
 * signed as on /api/webhooks/twilio (`readSigned`); 400 with the issues when it isn't a
 * status report. A report is recorded on its reply (`recordStatus`), unless a further
 * status already is; 204 either way, a report about no reply included. 503 when the
 * database can't be reached.
 */
export async function POST(request: Request) {
  const form = await readSigned(request);
  if (!form) {
    return Response.json(
      {
        error: "The request isn't signed by the Twilio account.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 401, headers },
    );
  }

  const report = PostRequestSchema.safeParse(Object.fromEntries(form));
  if (!report.success) {
    return Response.json(
      {
        error: "Invalid status report.",
        issues: report.error.issues as ErrorResponse["issues"],
      } satisfies ErrorResponse,
      { status: 400, headers },
    );
  }

  try {
    await recordStatus(report.data);
  } catch (error) {
    console.error(`/api/webhooks/twilio/status: can't be recorded: ${error}`);
    return Response.json(
      {
        error: "The status can't be recorded right now.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 503, headers },
    );
  }
  return new Response(null, { status: 204, headers });
}
