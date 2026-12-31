import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { GET } from "./route";

describe("GET /api/inngest", () => {
  it("tells the engine the app serves 9 functions: the channel reply workflow, its failure handler, the approval workflow, its failure handler, the reminders, the watch, the ticket sync, the reconcile and the retention job", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/inngest"),
      {
        params: Promise.resolve({}),
      },
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ function_count: 9, mode: "dev" });
  });
});
