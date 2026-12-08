import { connection } from "next/server";

import { config } from "@/lib/config";
import { isDatabaseReachable } from "@/lib/health";

/**
 * Health check: GET /api/health
 *
 * Runs `SELECT 1` against the database. Responds 200 with `{ status: "ok", commit }`
 * when it answers, or 503 with `{ status: "unavailable", commit }` when it is
 * unreachable or too slow. `commit` is the short SHA of the running build ("local" on
 * your machine). It runs per request and is never cached, so it always describes the
 * live server.
 */
export async function GET() {
  // Opt out of prerendering: a health check must answer from the running server.
  await connection();
  const healthy = await isDatabaseReachable();

  return Response.json(
    { status: healthy ? "ok" : "unavailable", commit: config.commit },
    { status: healthy ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
