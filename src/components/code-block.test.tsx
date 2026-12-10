// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { Markdown } from "./markdown";

afterEach(cleanup);

const SOURCE = [
  "Here is the code:",
  "",
  "```ts",
  'const total = 1234 * 5678; // "exact"',
  "console.log(total);",
  "```",
].join("\n");

describe("Markdown code blocks", () => {
  it("highlights fenced code with rehype-highlight", () => {
    const { container } = render(<Markdown>{SOURCE}</Markdown>);
    const code = container.querySelector("pre code")!;
    expect(code.className).toContain("hljs");
    expect(code.className).toContain("language-ts");
    expect(code.querySelector(".hljs-keyword")?.textContent).toBe("const");
  });

  it("copies the block's text, the code without the highlighting markup", async () => {
    const user = userEvent.setup();
    render(<Markdown>{SOURCE}</Markdown>);

    await user.click(screen.getByRole("button", { name: "Copy code" }));

    const copied = await navigator.clipboard.readText();
    expect(copied).toBe(
      'const total = 1234 * 5678; // "exact"\nconsole.log(total);\n',
    );
    expect(copied).not.toContain("<span");
    expect(screen.getByRole("button", { name: "Copied" })).toBeDefined();
  });

  it("leaves inline code as inline code, without a copy button", () => {
    const { container } = render(<Markdown>{"Run `pnpm chat`."}</Markdown>);
    expect(container.querySelector("pre")).toBeNull();
    expect(container.querySelector("code")?.className).toContain("bg-muted");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
