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

const NEEDS_KEY = {
  error: "Enter the chat's access key below, then try saving the split again.",
  needsKey: true,
};

beforeEach(() => {
  sessionStorage.clear();
  actions.saveSplit.mockReset();
  actions.addPromptVersion.mockReset();
});

afterEach(cleanup);

describe("SplitForm", () => {
  it("submits the shares and the stored key when Save the split is clicked", async () => {
    sessionStorage.setItem("workbot-chat-key", "the-key");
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
    expect(form.get("key")).toBe("the-key");
  });

  it("asks for the key again, with the message, when a saved key is wrong", async () => {
    // A new answer per call, as from the server.
    actions.saveSplit.mockImplementation(async () => ({ ...NEEDS_KEY }));
    render(<SplitForm versions={[{ version: 1, share: 100 }]} />);
    const save = screen.getByRole("button", { name: "Save the split" });

    await userEvent.click(save);
    const field = await screen.findByLabelText(/needs the chat's access key/);
    await userEvent.type(field, "wrong");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    // The key is saved: the old refusal and its field go.
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(sessionStorage.getItem("workbot-chat-key")).toBe("wrong");

    await userEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Enter the chat's access key",
    );
    expect(screen.getByLabelText(/needs the chat's access key/)).toBeTruthy();
    expect(actions.saveSplit).toHaveBeenCalledTimes(2);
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
  const ADD_NEEDS_KEY = {
    error:
      "Enter the chat's access key below, then try adding a version again.",
    needsKey: true,
  };

  it("keeps the typed note and text, and adds exactly them once the key is saved", async () => {
    // As the server does: a refusal sends the fields back, the key left out.
    actions.addPromptVersion
      .mockImplementationOnce(async (_: unknown, form: FormData) => ({
        ...ADD_NEEDS_KEY,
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

    await userEvent.type(
      screen.getByLabelText(/needs the chat's access key/),
      "the-key",
    );
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Add a version" }),
    );

    await screen.findByText("Added version 2, with no traffic yet.");
    const form = actions.addPromptVersion.mock.calls[1]![1] as FormData;
    expect(form.get("note")).toBe("Shorter");
    expect(form.get("text")).toBe("You are WorkBot v2.");
    expect(form.get("key")).toBe("the-key");
  });

  it("keeps the typed shares when the split is refused", async () => {
    sessionStorage.setItem("workbot-chat-key", "the-key");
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
    sessionStorage.setItem("workbot-chat-key", "the-key");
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

  it("saves only the key when Enter is pressed in the key field", async () => {
    actions.saveSplit.mockImplementation(async () => ({ ...NEEDS_KEY }));
    render(<SplitForm versions={[{ version: 1, share: 100 }]} />);
    await userEvent.click(
      screen.getByRole("button", { name: "Save the split" }),
    );
    await userEvent.type(
      await screen.findByLabelText(/needs the chat's access key/),
      "the-key{Enter}",
    );

    expect(sessionStorage.getItem("workbot-chat-key")).toBe("the-key");
    expect(actions.saveSplit).toHaveBeenCalledTimes(1);
  });
});
