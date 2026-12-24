// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { PendingButton } from "./pending-button";

afterEach(() => {
  cleanup();
});

describe("PendingButton", () => {
  it("submits its form when clicked, with no type given", async () => {
    let submitted = 0;
    const user = userEvent.setup();
    render(
      <form action={() => void (submitted += 1)}>
        <PendingButton busyLabel="Syncing…">Sync now</PendingButton>
      </form>,
    );

    await user.click(screen.getByRole("button", { name: "Sync now" }));

    expect(submitted).toBe(1);
  });

  it("shows its label, enabled and not busy, while no action runs", () => {
    const html = renderToStaticMarkup(
      <form>
        <PendingButton type="submit" busyLabel="Thinking…">
          Ask
        </PendingButton>
      </form>,
    );

    expect(html).toMatch(/<button[^>]*>Ask<\/button>/);
    // The attribute, not the disabled: classes the button always has.
    expect(html).not.toMatch(/\sdisabled(=|\s|>)/);
    expect(html).toContain('aria-busy="false"');
    expect(html).not.toContain("Thinking…");
  });

  it("shows a spinner and the busy label, disabled, while the form's action runs", async () => {
    let finish!: () => void;
    const action = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    const user = userEvent.setup();
    render(
      <form action={action}>
        <PendingButton type="submit" busyLabel="Reading the recording…">
          Attach a recording
        </PendingButton>
      </form>,
    );

    await user.click(
      screen.getByRole("button", { name: "Attach a recording" }),
    );

    const busy = await screen.findByRole("button", {
      name: "Reading the recording…",
    });
    expect(busy).toHaveProperty("disabled", true);
    expect(busy.getAttribute("aria-busy")).toBe("true");
    expect(busy.querySelector("svg.motion-safe\\:animate-spin")).not.toBeNull();

    await act(async () => finish());
    expect(
      await screen.findByRole("button", { name: "Attach a recording" }),
    ).toHaveProperty("disabled", false);
  });
});
