import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { StatusButtons } from "./status-buttons";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));

/** The text of each button, in order. */
function buttons(html: string) {
  return [...html.matchAll(/<button[^>]*>([^<]*(?:<!-- -->[^<]*)*)<\/button>/g)]
    .map(([, text]) => text?.replaceAll("<!-- -->", ""))
    .filter(Boolean);
}

describe("StatusButtons", () => {
  const id = crypto.randomUUID();

  it("shows one button for each status other than the current one", () => {
    expect(
      buttons(
        renderToStaticMarkup(
          <StatusButtons request={{ id, status: "open" }} />,
        ),
      ),
    ).toEqual(["Move to In progress", "Move to Done"]);
    expect(
      buttons(
        renderToStaticMarkup(
          <StatusButtons request={{ id, status: "in_progress" }} />,
        ),
      ),
    ).toEqual(["Move to Open", "Move to Done"]);
    expect(
      buttons(
        renderToStaticMarkup(
          <StatusButtons request={{ id, status: "done" }} />,
        ),
      ),
    ).toEqual(["Move to Open", "Move to In progress"]);
  });

  it("puts each button in its own form that submits it", () => {
    const html = renderToStaticMarkup(
      <StatusButtons request={{ id, status: "open" }} />,
    );

    expect(html.match(/<form/g)).toHaveLength(2);
    expect(html.match(/<button[^>]*type="submit"/g)).toHaveLength(2);
  });
});
