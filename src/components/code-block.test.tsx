// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Markdown } from "./markdown";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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

  it("says the copy failed when the clipboard refuses", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const refusals = [
      {
        writeText: vi
          .fn()
          .mockRejectedValue(new Error("Write permission denied")),
      },
      undefined,
    ];
    try {
      for (const clipboard of refusals) {
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: clipboard,
        });
        const unhandled = vi.fn();
        process.once("unhandledRejection", unhandled);
        vi.useFakeTimers({
          toFake: ["setTimeout", "clearTimeout"],
          shouldAdvanceTime: true,
        });
        render(<Markdown>{SOURCE}</Markdown>);

        fireEvent.click(screen.getByRole("button", { name: "Copy code" }));

        expect(
          await screen.findByRole("button", { name: "Copy failed" }),
        ).toBeDefined();
        await act(() => vi.advanceTimersByTimeAsync(2000));
        expect(screen.getByRole("button", { name: "Copy code" })).toBeDefined();
        await new Promise((resolve) => setImmediate(resolve));
        process.off("unhandledRejection", unhandled);
        expect(unhandled).not.toHaveBeenCalled();

        cleanup();
        vi.useRealTimers();
      }
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});
