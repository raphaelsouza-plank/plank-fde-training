import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import AssistantPage, { metadata } from "./page";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

describe("AssistantPage", () => {
  it("titles the console's assistant, and loads the chat after the page", async () => {
    const html = renderToStaticMarkup(await AssistantPage());
    expect(html).toContain(">Assistant</h1>");
    expect(html).toContain("starts fresh each visit");
    expect(metadata.title).toBe("Assistant");
  });
});
