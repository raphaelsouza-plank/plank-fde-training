// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StatusButtons } from "./status-buttons";

// The Server Action is tested in actions.test.ts; here only what the buttons do with it.
const actions = vi.hoisted(() => ({ changeStatus: vi.fn() }));
vi.mock("./actions", () => actions);

afterEach(() => {
  cleanup();
});

/** The text of each button, in order. */
function buttons(html: string) {
  return [...html.matchAll(/<button[^>]*>([^<]*(?:<!-- -->[^<]*)*)<\/button>/g)]
    .map(([, text]) => text?.replaceAll("<!-- -->", ""))
    .filter(Boolean);
}

describe("StatusButtons", () => {
  const id = crypto.randomUUID();

  it("shows one button for each status other than the current one", () => {
    expect(
      buttons(
        renderToStaticMarkup(
          <StatusButtons request={{ id, status: "open" }} />,
        ),
      ),
    ).toEqual(["Move to In progress", "Move to Done"]);
    expect(
      buttons(
        renderToStaticMarkup(
          <StatusButtons request={{ id, status: "in_progress" }} />,
        ),
      ),
    ).toEqual(["Move to Open", "Move to Done"]);
    expect(
      buttons(
        renderToStaticMarkup(
          <StatusButtons request={{ id, status: "done" }} />,
        ),
      ),
    ).toEqual(["Move to Open", "Move to In progress"]);
  });

  it("puts each button in its own form that submits it", () => {
    const html = renderToStaticMarkup(
      <StatusButtons request={{ id, status: "open" }} />,
    );

    expect(html.match(/<form/g)).toHaveLength(2);
    expect(html.match(/<button[^>]*type="submit"/g)).toHaveLength(2);
  });

  it("disables the pressed button and says it is moving while the change runs", async () => {
    actions.changeStatus.mockImplementation(() => new Promise(() => {}));
    const user = userEvent.setup();
    render(<StatusButtons request={{ id, status: "open" }} />);

    await user.click(screen.getByRole("button", { name: "Move to Done" }));

    const busy = await screen.findByRole("button", { name: /Moving/ });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(
      (
        screen.getByRole("button", {
          name: "Move to In progress",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });
});
