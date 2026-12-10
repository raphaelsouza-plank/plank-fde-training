import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import AssistantPage, { metadata } from "./page";

describe("AssistantPage", () => {
  it("titles the console's assistant, and loads the chat after the page", () => {
    const html = renderToStaticMarkup(<AssistantPage />);
    expect(html).toContain(">Assistant</h1>");
    expect(html).toContain("starts fresh each visit");
    expect(metadata.title).toBe("Assistant");
  });
});
