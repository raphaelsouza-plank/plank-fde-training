// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FileUpload, type UploadState } from "./file-upload";

afterEach(() => {
  cleanup();
});

const ACCEPT = ".pdf,image/png,image/jpeg,image/webp";

function upload(
  action: (state: UploadState, formData: FormData) => Promise<UploadState>,
) {
  return (
    <FileUpload
      action={action}
      name="document"
      accept={ACCEPT}
      label="File it from a document"
      busyLabel="Reading the document…"
      inputLabel="Document"
    />
  );
}

describe("FileUpload", () => {
  it("renders a hidden file input with its name and types, and the button's label", () => {
    const html = renderToStaticMarkup(upload(async () => ({ error: null })));

    expect(html).toMatch(/<input[^>]*type="file"[^>]*>/);
    expect(html).toContain('name="document"');
    expect(html).toContain(`accept="${ACCEPT}"`);
    expect(html).toContain('aria-label="Document"');
    expect(html).toMatch(/<input[^>]*hidden/);
    expect(html).toMatch(/<button[^>]*>File it from a document<\/button>/);
    expect(html).not.toContain('role="alert"');
  });

  it("submits the form as soon as a file is chosen, and shows the action's error", async () => {
    const action = vi.fn(async () => ({
      error: "That file isn't a PDF or an image.",
    }));
    const user = userEvent.setup();
    render(upload(action));

    await user.upload(
      screen.getByLabelText("Document"),
      new File(["%PDF-1.7"], "invoice.pdf", { type: "application/pdf" }),
    );

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "That file isn't a PDF or an image.",
    );
    expect(action).toHaveBeenCalledOnce();
    // jsdom's FormData doesn't read files picked by user.upload, so check the input.
    const input = screen.getByLabelText("Document") as HTMLInputElement;
    expect(input.files?.[0]?.name).toBe("invoice.pdf");
  });

  it("opens the file picker from the button", async () => {
    const user = userEvent.setup();
    render(upload(async () => ({ error: null })));
    const input = screen.getByLabelText("Document") as HTMLInputElement;
    const click = vi.spyOn(input, "click");

    await user.click(
      screen.getByRole("button", { name: "File it from a document" }),
    );

    expect(click).toHaveBeenCalledOnce();
  });
});
