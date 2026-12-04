import { connection } from "next/server";

import { config } from "@/lib/config";

/**
 * Health check: GET /api/health
 *
 * Responds 200 with the running build's environment and version. It must run on
 * every request, never be prerendered or cached, so it reflects the live server.
 */
export async function GET() {
  // With Cache Components, a GET handler is prerendered at build time unless it
  // waits for a request. connection() makes it run per request.
  await connection();

  return Response.json(
    {
      status: "ok",
      environment: config.environment,
      version: config.version,
      timestamp: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
