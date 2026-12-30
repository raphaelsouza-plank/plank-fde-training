// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SyncButton } from "./sync-button";

const PULL_ERROR = "The pull failed: GitHub couldn't be reached.";
vi.mock("./actions", () => ({
  syncNow: vi.fn(async () => ({ error: PULL_ERROR })),
  reconcileNow: vi.fn(async () => ({
    error: null,
    pulled: 12,
    missed: 1,
    gone: 2,
  })),
}));

afterEach(() => {
  cleanup();
});

describe("SyncButton", () => {
  it("shows the action's error, and asks for no key", async () => {
    const user = userEvent.setup();
    render(<SyncButton />);

    await user.click(screen.getByRole("button", { name: "Sync now" }));
    expect((await screen.findByRole("alert")).textContent).toBe(PULL_ERROR);
    expect(screen.queryByLabelText(/access key/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Save key" })).toBeNull();
  });

  it("as Reconcile now, says how many came, were missed and are gone", async () => {
    const user = userEvent.setup();
    render(<SyncButton reconcile />);

    await user.click(screen.getByRole("button", { name: "Reconcile now" }));

    expect((await screen.findByRole("status")).textContent).toBe(
      "Pulled 12 issues: 1 missed, 2 gone.",
    );
  });
});
