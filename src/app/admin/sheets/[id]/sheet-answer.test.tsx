import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SheetAnswerView } from "./sheet-answer";

/** The markup without React's text separators, as a reader sees the text. */
const text = (element: React.ReactElement) =>
  renderToStaticMarkup(element).replaceAll("<!-- -->", "");

describe("SheetAnswerView", () => {
  it("shows the answer, then each query's SQL with its rows, a refused one beside the one that answered", () => {
    const html = text(
      <SheetAnswerView
        answer={{
          answer: "155 units sold.",
          stopped: "answered",
          queries: [
            {
              sql: "DELETE FROM sheet",
              ok: false,
              error: "Only a SELECT may run, not DELETE.",
            },
            {
              sql: "SELECT sum(quantity) AS units FROM sheet",
              ok: true,
              columns: ["units"],
              rows: [[155]],
              more: false,
            },
          ],
        }}
      />,
    );
    expect(html).toContain("155 units sold.");
    expect(html).toContain("Query 1 (refused)");
    expect(html).toContain("DELETE FROM sheet");
    expect(html).toContain("Only a SELECT may run, not DELETE.");
    expect(html).toContain("SELECT sum(quantity) AS units FROM sheet");
    expect(html).toMatch(/<th[^>]*>units<\/th>/);
    expect(html).toMatch(/<td[^>]*>155<\/td>/);
    expect(html.indexOf("DELETE FROM sheet")).toBeLessThan(
      html.indexOf("SELECT sum(quantity)"),
    );
  });

  it("says when more rows matched, and why there is no answer when a limit stopped it", () => {
    const html = text(
      <SheetAnswerView
        answer={{
          answer: null,
          stopped: "steps",
          queries: [
            {
              sql: "SELECT * FROM sheet",
              ok: true,
              columns: ["order"],
              rows: Array.from({ length: 50 }, (_, i) => [`ORD-${i}`]),
              more: true,
            },
          ],
        }}
      />,
    );
    expect(html).toContain("It stopped at its step limit before answering.");
    expect(html).toContain("More rows matched; the first 50 are shown.");
  });
});
