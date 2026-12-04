import { connection } from "next/server";

import { config } from "@/lib/config";

/**
 * Health check: GET /api/health
 *
 * Responds 200 with `{ status: "ok", commit }`, where commit is the short SHA of the
 * running build ("local" on your machine). It runs per request and is never cached,
 * so it always describes the live server.
 */
export async function GET() {
  // Opt out of prerendering: a health check must answer from the running server.
  await connection();

  return Response.json(
    { status: "ok", commit: config.commit },
    { headers: { "Cache-Control": "no-store" } },
  );
}
