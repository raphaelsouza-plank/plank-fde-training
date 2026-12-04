import { type ChildProcess, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs the real production build with `next start`, so this catches what unit tests
// cannot: whether Next.js prerendered the route at build time instead of running it
// on each request.

const PORT = 3999;
const BASE_URL = `http://localhost:${PORT}`;
const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");

let server: ChildProcess;

async function waitForServer(timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      throw new Error(
        `next start exited with code ${server.exitCode}. Did you run npm run build?`,
      );
    }
    try {
      await fetch(`${BASE_URL}/api/health`);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`next start did not respond within ${timeoutMs}ms`);
}

beforeAll(async () => {
  server = spawn(process.execPath, [nextBin, "start", "--port", String(PORT)], {
    stdio: "ignore",
  });
  await waitForServer(20_000);
});

afterAll(() => {
  server?.kill();
});

describe("GET /api/health (production build)", () => {
  it("responds 200 with JSON and no-store", async () => {
    const response = await fetch(`${BASE_URL}/api/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      status: "ok",
      environment: "production",
      version: expect.any(String),
    });
  });

  it("runs on every request instead of serving a build-time snapshot", async () => {
    const first = await (await fetch(`${BASE_URL}/api/health`)).json();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await (await fetch(`${BASE_URL}/api/health`)).json();

    expect(second.timestamp).not.toBe(first.timestamp);
  });
});
