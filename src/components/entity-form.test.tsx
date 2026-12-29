// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type FormField } from "@/lib/entity-model";

import { EntityForm } from "./entity-form";

const FIELDS: FormField[] = [
  { name: "name", label: "Name", type: "text", required: true, max: 200 },
  { name: "email", label: "Email", type: "email", required: false },
  { name: "size", label: "Size", type: "number", required: false },
  { name: "open", label: "Open", type: "boolean", required: false },
];

const action = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  action.mockReset();
});

afterEach(cleanup);

describe("EntityForm", () => {
  it("shows an input per field, marks the optional ones, and a checkbox for a boolean", () => {
    render(<EntityForm fields={FIELDS} action={action} noun="shop" />);
    expect(screen.getByLabelText("Name")).toHaveProperty("required", true);
    expect(screen.getByLabelText("Name")).toHaveProperty("maxLength", 200);
    expect(screen.getByLabelText("Email (optional)")).toHaveProperty(
      "type",
      "email",
    );
    expect(screen.getByLabelText("Size (optional)")).toHaveProperty(
      "type",
      "number",
    );
    expect(screen.getByLabelText("Open")).toHaveProperty("type", "checkbox");
    expect(screen.getByRole("button", { name: "Add the shop" })).toBeTruthy();
  });

  it("sends the fields with the stored key, and shows what was added", async () => {
    sessionStorage.setItem("workbot-chat-key", "the-key");
    action.mockResolvedValue({ error: null, saved: "Added the shop." });
    render(<EntityForm fields={FIELDS} action={action} noun="shop" />);
    await userEvent.type(screen.getByLabelText("Name"), "Corner shop");
    await userEvent.click(screen.getByRole("button", { name: "Add the shop" }));

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Added the shop."),
    );
    const sent = action.mock.calls[0]![1] as FormData;
    expect(sent.get("name")).toBe("Corner shop");
    expect(sent.get("key")).toBe("the-key");
  });

  it("shows a refusal's message and starts from what was typed", async () => {
    action.mockResolvedValue({
      error: "Email must be an email address.",
      values: { name: "Corner shop", email: "corner" },
    });
    render(<EntityForm fields={FIELDS} action={action} noun="shop" />);
    await userEvent.type(screen.getByLabelText("Name"), "Corner shop");
    await userEvent.click(screen.getByRole("button", { name: "Add the shop" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Email must be an email address.",
      ),
    );
    expect(screen.getByLabelText("Email (optional)")).toHaveProperty(
      "value",
      "corner",
    );
  });

  it("asks for the access key when the action needs it, and keeps it for the tab", async () => {
    action.mockResolvedValue({
      error: "Enter the chat's access key below, then add the shop again.",
      needsKey: true,
      values: { name: "Corner shop" },
    });
    render(<EntityForm fields={FIELDS} action={action} noun="shop" />);
    await userEvent.type(screen.getByLabelText("Name"), "Corner shop");
    await userEvent.click(screen.getByRole("button", { name: "Add the shop" }));

    const key = await screen.findByLabelText(
      "Adding a shop needs the chat's access key.",
    );
    await userEvent.type(key, "the-key");
    await userEvent.click(screen.getByRole("button", { name: "Save key" }));
    expect(sessionStorage.getItem("workbot-chat-key")).toBe("the-key");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
