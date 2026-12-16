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
