import { afterEach, describe, expect, it, vi } from "vitest";

import { getProvider } from "@/lib/llm";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getProvider", () => {
  it("uses Anthropic's API by default", () => {
    vi.stubEnv("LLM_PROVIDER", undefined);
    expect(getProvider().name).toBe("anthropic");
  });

  it("uses the Claude CLI when LLM_PROVIDER=claude-cli in development", () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("LLM_PROVIDER", "claude-cli");
    expect(getProvider().name).toBe("claude");
  });

  it("refuses the Claude CLI on a deployment", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("LLM_PROVIDER", "claude-cli");
    expect(() => getProvider()).toThrow("allowed only in development");
  });
});
