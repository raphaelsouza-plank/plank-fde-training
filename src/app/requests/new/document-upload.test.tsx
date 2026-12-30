// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DocumentUpload } from "./document-upload";

// The Server Action is tested in actions.test.ts; here only what the page does with it.
const actions = vi.hoisted(() => ({ submitDocument: vi.fn() }));
vi.mock("./actions", () => actions);

beforeEach(() => {
  actions.submitDocument.mockReset();
});

afterEach(() => {
  cleanup();
});

const PDF = new File(["%PDF-1.7"], "invoice-6.pdf", {
  type: "application/pdf",
});

describe("DocumentUpload", () => {
  it("sends the file, and no key, once it is chosen", async () => {
    actions.submitDocument.mockResolvedValue({ error: null });
    const user = userEvent.setup();
    render(<DocumentUpload />);

    await user.upload(screen.getByLabelText("Document"), PDF);

    await vi.waitFor(() =>
      expect(actions.submitDocument).toHaveBeenCalledOnce(),
    );
    const [, form] = actions.submitDocument.mock.calls[0]!;
    expect((form as FormData).get("document")).toBeInstanceOf(File);
    expect((form as FormData).has("key")).toBe(false);
  });

  it("shows the action's error, and asks for no key", async () => {
    actions.submitDocument.mockResolvedValue({
      error: "That file is over 5 MB. Choose a smaller one.",
    });
    const user = userEvent.setup();
    render(<DocumentUpload />);

    await user.upload(screen.getByLabelText("Document"), PDF);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "That file is over 5 MB. Choose a smaller one.",
    );
    expect(screen.queryByLabelText(/access key/)).toBeNull();
  });
});
