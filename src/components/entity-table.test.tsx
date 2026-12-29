import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { type FormField } from "@/lib/entity-model";

import { EntityTable } from "./entity-table";

const FIELDS: FormField[] = [
  { name: "name", label: "Name", type: "text", required: true },
  { name: "email", label: "Email", type: "email", required: false },
  { name: "open", label: "Open", type: "boolean", required: false },
];

describe("EntityTable", () => {
  it("says there are none yet", () => {
    expect(
      renderToStaticMarkup(
        <EntityTable fields={FIELDS} rows={[]} noun="shops" />,
      ),
    ).toContain("No shops yet.");
  });

  it("shows a column per field and the day each was added, a dash when empty", () => {
    const html = renderToStaticMarkup(
      <EntityTable
        fields={FIELDS}
        noun="shops"
        rows={[
          {
            id: "1",
            createdAt: new Date("2026-12-29T10:00:00Z"),
            name: "Corner shop",
            email: null,
            open: true,
          },
        ]}
      />,
    );
    const cells = [...html.matchAll(/<t[hd][^>]*>([^<]*)<\/t[hd]>/g)].map(
      (m) => m[1],
    );
    expect(cells).toEqual([
      "Name",
      "Email",
      "Open",
      "Added",
      "Corner shop",
      "—",
      "Yes",
      "2026-12-29",
    ]);
  });
});
