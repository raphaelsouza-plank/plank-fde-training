import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { GET } from "./route";

describe("GET /api/inngest", () => {
  it("tells the engine the app serves 7 functions: the approval workflow, its failure handler, the reminders, the watch, the ticket sync, the reconcile and the retention job", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/inngest"),
      {
        params: Promise.resolve({}),
      },
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ function_count: 7, mode: "dev" });
  });
});
