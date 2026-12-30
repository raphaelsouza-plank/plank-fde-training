// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AddVersionForm, SplitForm } from "./prompt-forms";

// The Server Actions, scripted: each call answers the next state.
const actions = vi.hoisted(() => ({
  saveSplit: vi.fn(),
  addPromptVersion: vi.fn(),
}));
vi.mock("./actions", () => actions);

beforeEach(() => {
  actions.saveSplit.mockReset();
  actions.addPromptVersion.mockReset();
});

afterEach(cleanup);

describe("SplitForm", () => {
  it("submits the shares, and no key, when Save the split is clicked", async () => {
    actions.saveSplit.mockResolvedValue({
      error: null,
      saved: "Saved the split. New chats follow it.",
    });
    render(
      <SplitForm
        versions={[
          { version: 1, share: 100 },
          { version: 2, share: 0 },
        ]}
      />,
    );
    const [first, second] = screen.getAllByRole("spinbutton");
    await userEvent.clear(first!);
    await userEvent.type(first!, "50");
    await userEvent.clear(second!);
    await userEvent.type(second!, "50");
    await userEvent.click(
      screen.getByRole("button", { name: "Save the split" }),
    );

    await screen.findByText("Saved the split. New chats follow it.");
    const form = actions.saveSplit.mock.calls[0]![1] as FormData;
    expect(form.get("share-1")).toBe("50");
    expect(form.get("share-2")).toBe("50");
    expect(form.has("key")).toBe(false);
    expect(screen.queryByLabelText(/access key/)).toBeNull();
  });
});

describe("AddVersionForm", () => {
  it("submits the note and the text when Add a version is clicked", async () => {
    actions.addPromptVersion.mockResolvedValue({
      error: null,
      saved: "Added version 2, with no traffic yet.",
    });
    render(<AddVersionForm current="You are WorkBot." />);
    await userEvent.type(screen.getByLabelText("Note"), "Shorter");
    await userEvent.click(
      screen.getByRole("button", { name: "Add a version" }),
    );

    await screen.findByText("Added version 2, with no traffic yet.");
    const form = actions.addPromptVersion.mock.calls[0]![1] as FormData;
    expect(form.get("note")).toBe("Shorter");
    expect(form.get("text")).toBe("You are WorkBot.");
  });
});

describe("after a refusal", () => {
  it("keeps the typed note and text, and adds exactly them on the next try", async () => {
    // As the server does: a refusal sends the fields back.
    actions.addPromptVersion
      .mockImplementationOnce(async (_: unknown, form: FormData) => ({
        error: "Something went wrong adding a version. Try again.",
        values: {
          note: String(form.get("note")),
          text: String(form.get("text")),
        },
      }))
      .mockImplementationOnce(async () => ({
        error: null,
        saved: "Added version 2, with no traffic yet.",
      }));
    render(<AddVersionForm current="You are WorkBot." />);
    const note = screen.getByLabelText("Note") as HTMLInputElement;
    const text = screen.getByLabelText("Text") as HTMLTextAreaElement;
    await userEvent.type(note, "Shorter");
    await userEvent.clear(text);
    await userEvent.type(text, "You are WorkBot v2.");
    await userEvent.click(
      screen.getByRole("button", { name: "Add a version" }),
    );

    await screen.findByRole("alert");
    expect(note.value).toBe("Shorter");
    expect(text.value).toBe("You are WorkBot v2.");

    await userEvent.click(
      screen.getByRole("button", { name: "Add a version" }),
    );

    await screen.findByText("Added version 2, with no traffic yet.");
    const form = actions.addPromptVersion.mock.calls[1]![1] as FormData;
    expect(form.get("note")).toBe("Shorter");
    expect(form.get("text")).toBe("You are WorkBot v2.");
  });

  it("keeps the typed shares when the split is refused", async () => {
    actions.saveSplit.mockImplementation(
      async (_: unknown, form: FormData) => ({
        error: "The shares must add up to 100.",
        values: {
          "share-1": String(form.get("share-1")),
          "share-2": String(form.get("share-2")),
        },
      }),
    );
    render(
      <SplitForm
        versions={[
          { version: 1, share: 100 },
          { version: 2, share: 0 },
        ]}
      />,
    );
    const [first, second] = screen.getAllByRole(
      "spinbutton",
    ) as HTMLInputElement[];
    await userEvent.clear(first!);
    await userEvent.type(first!, "60");
    await userEvent.clear(second!);
    await userEvent.type(second!, "30");
    await userEvent.click(
      screen.getByRole("button", { name: "Save the split" }),
    );

    await screen.findByText("The shares must add up to 100.");
    expect(first!.value).toBe("60");
    expect(second!.value).toBe("30");
  });

  it("starts again from the saved values after a save succeeds", async () => {
    actions.addPromptVersion.mockImplementation(async () => ({
      error: null,
      saved: "Added version 2, with no traffic yet.",
    }));
    render(<AddVersionForm current="You are WorkBot." />);
    await userEvent.type(screen.getByLabelText("Note"), "Shorter");
    await userEvent.type(screen.getByLabelText("Text"), " Be brief.");
    await userEvent.click(
      screen.getByRole("button", { name: "Add a version" }),
    );
    await screen.findByText("Added version 2, with no traffic yet.");

    await waitFor(() =>
      expect((screen.getByLabelText("Note") as HTMLInputElement).value).toBe(
        "",
      ),
    );
    expect((screen.getByLabelText("Text") as HTMLTextAreaElement).value).toBe(
      "You are WorkBot.",
    );
  });
});
