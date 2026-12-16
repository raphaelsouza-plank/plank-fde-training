// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCESS_KEY_STORAGE } from "@/lib/access-key";

import { DocumentUpload } from "./document-upload";

// The Server Action is tested in actions.test.ts; here only what the page does with it.
const actions = vi.hoisted(() => ({ submitDocument: vi.fn() }));
vi.mock("./actions", () => actions);

beforeEach(() => {
  actions.submitDocument.mockReset();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});

const PDF = new File(["%PDF-1.7"], "invoice-6.pdf", {
  type: "application/pdf",
});

describe("DocumentUpload", () => {
  it("sends the key kept in the tab with the file", async () => {
    sessionStorage.setItem(ACCESS_KEY_STORAGE, "kept-key");
    actions.submitDocument.mockResolvedValue({ error: null });
    const user = userEvent.setup();
    render(<DocumentUpload />);

    await user.upload(screen.getByLabelText("Document"), PDF);

    await vi.waitFor(() =>
      expect(actions.submitDocument).toHaveBeenCalledOnce(),
    );
    const [, form] = actions.submitDocument.mock.calls[0]!;
    expect((form as FormData).get("key")).toBe("kept-key");
    expect(screen.queryByLabelText(/access key/)).toBeNull();
  });

  it("asks for the key when the action needs it, keeps it for the tab and sends it next time", async () => {
    actions.submitDocument.mockResolvedValueOnce({
      error: "Enter the chat's access key below, then choose the file again.",
      needsKey: true,
    });
    const user = userEvent.setup();
    render(<DocumentUpload />);

    await user.upload(screen.getByLabelText("Document"), PDF);
    const field = await screen.findByLabelText(
      "Filing from a document needs the chat's access key.",
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "access key below",
    );

    await user.type(field, "typed-key");
    await user.click(screen.getByRole("button", { name: "Save key" }));

    expect(sessionStorage.getItem(ACCESS_KEY_STORAGE)).toBe("typed-key");
    expect(screen.queryByRole("alert")).toBeNull();
    actions.submitDocument.mockResolvedValueOnce({ error: null });
    await act(async () => {
      await user.upload(screen.getByLabelText("Document"), PDF);
    });
    await vi.waitFor(() =>
      expect(actions.submitDocument).toHaveBeenCalledTimes(2),
    );
    expect(
      (actions.submitDocument.mock.calls[1]![1] as FormData).get("key"),
    ).toBe("typed-key");
  });
});
