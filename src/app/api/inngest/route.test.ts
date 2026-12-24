import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { GET } from "./route";

describe("GET /api/inngest", () => {
  it("tells the engine the app serves 5 functions: the approval workflow, its failure handler, the reminders, the watch and the ticket sync", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/inngest"),
      {
        params: Promise.resolve({}),
      },
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ function_count: 5, mode: "dev" });
  });
});
