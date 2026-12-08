import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import ErrorPage from "./error";

function render(error: unknown) {
  return renderToStaticMarkup(<ErrorPage error={error} retry={vi.fn()} />);
}

describe("the error boundary", () => {
  it("says something went wrong, as an alert", () => {
    const html = render(new Error("boom"));

    expect(html).toMatch(/<main[^>]*role="alert"/);
    expect(html).toContain(">Something went wrong</h1>");
  });

  it("never shows the error's message, which can hold server details", () => {
    const html = render(new Error("password=hunter2 at db.internal:5432"));

    expect(html).not.toContain("hunter2");
    expect(html).not.toContain("db.internal");
  });

  it("shows the digest of a server error, to match the server log", () => {
    const error = Object.assign(new Error("hidden"), { digest: "1234567890" });

    expect(render(error)).toContain("Error ID: 1234567890");
  });

  it("shows no error ID when there is none, or the thrown value is not an Error", () => {
    expect(render(new Error("boom"))).not.toContain("Error ID");
    expect(render("a string")).not.toContain("Error ID");
  });

  it("offers to try again and a way home", () => {
    const html = render(new Error("boom"));

    expect(html).toMatch(/<button[^>]*>.*Try again<\/button>/);
    expect(html).toMatch(/<a[^>]*href="\/"[^>]*>Back to home<\/a>/);
  });
});
