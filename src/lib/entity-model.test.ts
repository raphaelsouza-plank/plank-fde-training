import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  apiPathOf,
  EntityError,
  formFieldsOf,
  labelOf,
  pascalOf,
  readEntities,
  TEXT_MAX,
} from "./entity-model";

const VENDOR = {
  name: "vendor",
  plural: "vendors",
  access: "employee",
  fields: [{ name: "name", type: "text", required: true }],
};

/** Reads one description as `content/entities/<file>`, with `requests` a table written by hand. */
const read = (description: unknown, file = "vendor.json") =>
  readEntities(
    [
      {
        file: `content/entities/${file}`,
        text:
          typeof description === "string"
            ? description
            : JSON.stringify(description),
      },
    ],
    ["requests"],
  );

const withField = (field: unknown) => ({ ...VENDOR, fields: [field] });

describe("readEntities", () => {
  it("reads a description, filling in a text field's max and what isn't required", () => {
    const [vendor] = read({
      ...VENDOR,
      fields: [...VENDOR.fields, { name: "email", type: "email" }],
    });
    expect(vendor!.fields).toEqual([
      { name: "name", type: "text", required: true, max: TEXT_MAX },
      { name: "email", type: "email", required: false },
    ]);
  });

  it("reads the repository's own descriptions", () => {
    const files = ["vendor", "location"].map((name) => {
      const file = `content/entities/${name}.json`;
      return { file, text: readFileSync(file, "utf8") };
    });
    expect(readEntities(files, ["requests"]).map((e) => e.plural)).toEqual([
      "vendors",
      "locations",
    ]);
  });

  it.each([
    ["text that isn't JSON", "{ name:", /it isn't JSON/],
    [
      "an unknown field type",
      withField({ name: "born", type: "date" }),
      /fields\[0\]\.type/,
    ],
    [
      "a name in capitals",
      { ...VENDOR, name: "Vendor" },
      /The name must be lowercase/,
    ],
    [
      "a field name with a space",
      withField({ name: "post code", type: "text" }),
      /A field's name must be lowercase/,
    ],
    [
      "a field named twice",
      {
        ...VENDOR,
        fields: [VENDOR.fields[0], { name: "name", type: "email" }],
      },
      /The field "name" is named twice/,
    ],
    [
      "a name ending in _",
      { ...VENDOR, name: "vendor_" },
      /The name must be lowercase/,
    ],
    [
      "a field name with two _ in a row",
      withField({ name: "post__code", type: "text" }),
      /A field's name must be lowercase/,
    ],
    [
      "a name over 40 characters",
      { ...VENDOR, plural: "v".repeat(41) },
      /The plural must be lowercase/,
    ],
    [
      "a field named after a word the database keeps",
      withField({ name: "order", type: "number" }),
      /A field's name can't be "order", a word the database keeps/,
    ],
    [
      "a plural the database keeps",
      { ...VENDOR, plural: "user" },
      /The plural can't be "user"/,
    ],
    [
      "a field named key, which carries the access key",
      withField({ name: "key", type: "text" }),
      /key is the form field that carries the access key/,
    ],
    [
      "a field named like a column every table has",
      withField({ name: "created_at", type: "text" }),
      /columns every table has/,
    ],
    [
      "a max on a number",
      withField({ name: "size", type: "number", max: 3 }),
      /max/,
    ],
    [
      "a required boolean",
      withField({ name: "active", type: "boolean", required: true }),
      /required/,
    ],
    ["an unknown key", { ...VENDOR, colour: "red" }, /colour/],
    ["an unknown access", { ...VENDOR, access: "public" }, /access/],
    ["no fields", { ...VENDOR, fields: [] }, /fields/],
    [
      "the same plural as name",
      { ...VENDOR, plural: "vendor" },
      /plural must differ/,
    ],
    ["a generated index's name", { ...VENDOR, name: "tables" }, /index files/],
    [
      "a plural that is a table written by hand",
      { ...VENDOR, plural: "requests" },
      /the table "requests" already exists/,
    ],
  ])("refuses %s, naming the file", (_name, description, reason) => {
    expect(() => read(description)).toThrow(EntityError);
    expect(() => read(description)).toThrow(
      new RegExp(`^content/entities/vendor\\.json: [\\s\\S]*${reason.source}`),
    );
  });

  it("refuses a file not named after its entity", () => {
    expect(() => read(VENDOR, "supplier.json")).toThrow(
      /supplier\.json: its file must be named vendor\.json/,
    );
  });

  it("refuses two entities with one name or plural, naming both files", () => {
    const files = (second: object) =>
      [VENDOR, second].map((description, index) => ({
        file: `content/entities/${index === 0 ? "vendor" : "supplier"}.json`,
        text: JSON.stringify(description),
      }));
    expect(() =>
      readEntities(files({ ...VENDOR, name: "supplier" }), []),
    ).toThrow(
      /supplier\.json: "vendors" is already a name or plural in content\/entities\/vendor\.json/,
    );
  });
});

describe("names", () => {
  it("turns names into labels, type names and API paths", () => {
    expect(labelOf("work_sites")).toBe("Work sites");
    expect(pascalOf("work_site")).toBe("WorkSite");
    const [vendor] = read(VENDOR);
    expect(apiPathOf(vendor!)).toBe("/api/admin/vendors");
    expect(apiPathOf({ ...vendor!, access: "customer" })).toBe("/api/vendors");
  });

  it("gives the form a field's label, whether it is required, and a text field's max", () => {
    const [vendor] = read({
      ...VENDOR,
      fields: [...VENDOR.fields, { name: "active", type: "boolean" }],
    });
    expect(formFieldsOf(vendor!)).toEqual([
      { name: "name", label: "Name", type: "text", required: true, max: 200 },
      { name: "active", label: "Active", type: "boolean", required: false },
    ]);
  });
});
