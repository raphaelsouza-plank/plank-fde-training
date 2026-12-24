// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SyncButton } from "./sync-button";

const KEY_ERROR = "Enter the chat's access key below, then sync again.";
vi.mock("./actions", () => ({
  syncNow: vi.fn(async () => ({ error: KEY_ERROR, needsKey: true })),
}));

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

describe("SyncButton", () => {
  it("asks for the key, and asks again when the saved key is wrong", async () => {
    const user = userEvent.setup();
    render(<SyncButton />);

    await user.click(screen.getByRole("button", { name: "Sync now" }));
    expect((await screen.findByRole("alert")).textContent).toBe(KEY_ERROR);

    await user.type(screen.getByLabelText(/access key/), "nope");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    // Saved: the old prompt is answered.
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Sync now" }));
    // The wrong key's answer shows, with the key form to try again.
    expect((await screen.findByRole("alert")).textContent).toBe(KEY_ERROR);
    expect(screen.getByRole("button", { name: "Save key" })).toBeTruthy();
  });
});
