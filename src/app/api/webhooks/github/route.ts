import { config } from "@/lib/config";
import { receiveIssueEvent, signatureMatches } from "@/lib/github-webhook";
import { readBytes } from "@/lib/http";

import { MAX_BODY_BYTES, PostRequestSchema, type ErrorResponse } from "./types";

const headers = { "Cache-Control": "no-store" };

/**
 * GitHub's webhook: POST /api/webhooks/github
 *
 * Takes the repository's deliveries, signed with GITHUB_WEBHOOK_SECRET. 401 when the
 * secret isn't set or X-Hub-Signature-256 is missing or doesn't match the raw body
 * (compared in constant time), before anything is parsed. A signed delivery of any
 * event but `issues` answers 204 and changes nothing. An issues event is parsed with
 * its contract (400 with the issues when the body isn't JSON or doesn't fit, or is over
 * 1 MB), then applied when it is GITHUB_REPO's: `deleted` drops the issue's row, any
 * other action replaces it; 204 either way. 503 when the database can't be reached.
 */
export async function POST(request: Request) {
  const secret = config.githubWebhookSecret;
  const signature = request.headers.get("X-Hub-Signature-256");
  if (!secret || !signature) return unauthorized();

  const body = await readBytes(request, MAX_BODY_BYTES);
  if (body === null) {
    return invalid([
      {
        code: "too_big",
        message: `The body can be at most ${MAX_BODY_BYTES / 1_000_000} MB.`,
        path: [],
      },
    ]);
  }
  if (!signatureMatches(secret, body, signature)) return unauthorized();
  if (request.headers.get("X-GitHub-Event") !== "issues") return taken();

  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return invalid([
      { code: "invalid_json", message: "Body must be valid JSON.", path: [] },
    ]);
  }
  const event = PostRequestSchema.safeParse(json);
  if (!event.success) return invalid(event.error.issues);

  try {
    await receiveIssueEvent(event.data);
  } catch (error) {
    console.error(`/api/webhooks/github: the change can't be stored: ${error}`);
    return Response.json(
      {
        error: "The copy can't be updated right now.",
        issues: [],
      } satisfies ErrorResponse,
      { status: 503, headers },
    );
  }
  return taken();
}

function taken() {
  return new Response(null, { status: 204, headers });
}

function unauthorized() {
  return Response.json(
    {
      error: "The delivery isn't signed with the webhook's secret.",
      issues: [],
    } satisfies ErrorResponse,
    { status: 401, headers },
  );
}

function invalid(
  issues: { code: string; message: string; path: PropertyKey[] }[],
) {
  return Response.json(
    {
      error: "Invalid delivery.",
      issues: issues as ErrorResponse["issues"],
    } satisfies ErrorResponse,
    { status: 400, headers },
  );
}
