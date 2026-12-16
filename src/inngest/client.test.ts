import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The client as a fresh import sees the environment (config reads it lazily). */
async function client() {
  vi.resetModules();
  return (await import("./client")).inngest;
}

describe("the Inngest client", () => {
  it("runs in dev mode, against the local dev server, when no signing key is set", async () => {
    vi.stubEnv("INNGEST_SIGNING_KEY", "");
    vi.stubEnv("INNGEST_EVENT_KEY", "");

    const inngest = await client();

    expect(inngest.id).toBe("workbot");
    expect(inngest.mode).toBe("dev");
  });

  it("talks to Inngest Cloud once the signing key is set, whatever INNGEST_DEV says", async () => {
    vi.stubEnv("INNGEST_SIGNING_KEY", "signkey-prod-0123456789abcdef");
    vi.stubEnv("INNGEST_EVENT_KEY", "event-key-for-tests");
    vi.stubEnv("INNGEST_DEV", "1");

    const inngest = await client();

    expect(inngest.mode).toBe("cloud");
  });
});

describe("a deployment without the signing key", () => {
  it("stays in cloud mode, so the serve route refuses unsigned calls instead of running them", async () => {
    vi.stubEnv("INNGEST_SIGNING_KEY", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.resetModules();
    const { inngest } = await import("./client");
    const { POST } = await import("@/app/api/inngest/route");
    const { NextRequest } = await import("next/server");

    expect(inngest.mode).toBe("cloud");
    const response = await POST(
      new NextRequest(
        "https://workbot.example/api/inngest?fnId=workbot-reminders&stepId=step",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            event: {
              name: "reminders/requested",
              data: {
                documentId: "5b1f0f7e-0000-4000-8000-000000000001",
                requestId: "5b1f0f7e-0000-4000-8000-000000000002",
              },
            },
            events: [],
            steps: {},
            ctx: { run_id: "run", attempt: 0 },
          }),
        },
      ),
      { params: Promise.resolve({}) },
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});
