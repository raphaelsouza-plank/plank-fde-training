import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { catalog, catalogFor, TONES, withLeftOutProps } from "./catalog";

const COMPONENTS = [
  "Page",
  "Stack",
  "Grid",
  "Card",
  "Heading",
  "Text",
  "Metric",
  "Progress",
  "Badge",
  "Alert",
  "Table",
  "BarChart",
  "LineChart",
  "PieChart",
  "Timeline",
  "Tabs",
  "Form",
  "Input",
  "Textarea",
  "Select",
  "Checkbox",
  "Button",
];

type Definition = { props: z.ZodObject; description: string };
const components = catalog.data.components as Record<string, Definition>;
const props = (name: string) => components[name]!.props;

/** The prompt line that lists one component. */
function promptLine(name: string): string {
  const line = catalog
    .prompt()
    .split("\n")
    .find((l) => l.startsWith(`- ${name}: {`));
  if (!line) throw new Error(`The prompt doesn't list ${name}.`);
  return line;
}

describe("catalog", () => {
  it("has at least 15 components: the 22 WorkBot's views are built from", () => {
    expect(catalog.componentNames.length).toBeGreaterThanOrEqual(15);
    expect([...catalog.componentNames]).toEqual(COMPONENTS);
  });

  it("names the main components and the submit_request action in its prompt", () => {
    const prompt = catalog.prompt();
    for (const name of [
      "Page",
      "Card",
      "Metric",
      "Table",
      "BarChart",
      "Form",
      "Button",
    ]) {
      expect(prompt).toContain(`- ${name}: {`);
    }
    expect(prompt).toContain("- submit_request:");
    expect(prompt).toContain("AVAILABLE COMPONENTS (22)");
  });

  it.each(COMPONENTS)(
    "lists %s in the prompt with every one of its props and when to use it",
    (name) => {
      const line = promptLine(name);
      for (const prop of Object.keys(props(name).shape)) {
        expect(line).toMatch(new RegExp(`[{,] ${prop}\\??:`));
      }
      expect(line).toContain(components[name]!.description);
    },
  );

  it("describes every component in a full sentence", () => {
    for (const name of COMPONENTS) {
      expect(components[name]!.description.length).toBeGreaterThan(40);
    }
  });
});

describe("catalog props", () => {
  it("are nullable, not optional: every prop must be sent, null when empty", () => {
    for (const name of COMPONENTS) {
      const schema = props(name);
      const keys = Object.keys(schema.shape);
      // Leaving a prop out is an error, whichever component it is.
      for (const key of keys) {
        const withoutKey = Object.fromEntries(
          keys.filter((k) => k !== key).map((k) => [k, null]),
        );
        expect(schema.safeParse(withoutKey).success).toBe(false);
      }
    }
    expect(
      props("Card").safeParse({ title: null, description: null }).success,
    ).toBe(true);
  });

  it("give badges and alerts a tone from a fixed set", () => {
    for (const tone of TONES) {
      expect(props("Badge").safeParse({ text: "Open", tone }).success).toBe(
        true,
      );
    }
    expect(
      props("Badge").safeParse({ text: "Open", tone: "red" }).success,
    ).toBe(false);
    expect(
      props("Alert").safeParse({ title: "Limit", message: null, tone: "loud" })
        .success,
    ).toBe(false);
  });

  it("give a grid 2 to 4 columns", () => {
    const grid = (columns: number) =>
      props("Grid").safeParse({ columns, gap: null }).success;
    expect([1, 2, 3, 4, 5].map(grid)).toEqual([false, true, true, true, false]);
  });

  it("let a metric's value be text or a number", () => {
    const metric = (value: unknown) =>
      props("Metric").safeParse({
        label: "Spend",
        value,
        change: null,
        tone: null,
      }).success;
    expect(metric("$1,240")).toBe(true);
    expect(metric(17)).toBe(true);
    expect(metric(null)).toBe(false);
  });

  it("make submit_request take a request's fields, checking the team only when built with the teams", () => {
    const action = catalogFor(["engineering", "design"]).data.actions
      .submit_request as { params: z.ZodObject };
    // The browser's registry, built without them, leaves the team to the API.
    const browser = catalog.data.actions.submit_request as {
      params: z.ZodObject;
    };
    const marketing = {
      title: "x",
      details: null,
      team: "marketing",
      priority: null,
    };
    expect(browser.params.safeParse(marketing).success).toBe(true);
    expect(browser.params.safeParse({ ...marketing, team: "" }).success).toBe(
      false,
    );
    expect(
      action.params.safeParse({
        title: "Fix the login page",
        details: null,
        team: "engineering",
        priority: null,
      }).success,
    ).toBe(true);
    expect(
      action.params.safeParse({
        title: "x",
        details: null,
        team: "marketing",
        priority: null,
      }).success,
    ).toBe(false);
  });
});

describe("review fixes", () => {
  const submitRequest = catalog.data.actions.submit_request as {
    params: z.ZodObject;
  };
  const request = (title: string, details: string | null) =>
    submitRequest.params.safeParse({
      title,
      details,
      team: "design",
      priority: null,
    }).success;

  it("holds submit_request to the intake form's limits", () => {
    expect(request("Fix the login page", null)).toBe(true);
    expect(request("   ", null)).toBe(false);
    expect(request("x".repeat(121), null)).toBe(false);
    expect(request("Title", "x".repeat(2_001))).toBe(false);
    expect(request("Title", "x".repeat(2_000))).toBe(true);
  });

  it("caps free text: labels and cells at 200 characters, a paragraph at 2,000", () => {
    expect(
      props("Badge").safeParse({ text: "x".repeat(201), tone: "info" }).success,
    ).toBe(false);
    expect(
      props("Text").safeParse({ text: "x".repeat(2_000), muted: null }).success,
    ).toBe(true);
    expect(
      props("Text").safeParse({ text: "x".repeat(2_001), muted: null }).success,
    ).toBe(false);
    expect(
      props("Table").safeParse({
        caption: null,
        columns: [{ key: "title", label: "Title" }],
        rows: [{ title: "x".repeat(201) }],
      }).success,
    ).toBe(false);
  });

  it("tells the model Tabs needs one panel per label, and Table rows use the column keys", () => {
    expect(components.Tabs!.description).toContain(
      "exactly one child per label",
    );
    expect(components.Table!.description).toContain("only the keys in columns");
    expect(components.Grid!.description).toContain("columns is required");
  });

  /** A Page holding a Form with a bound Input and a Button that runs submit_request. */
  const requestForm = (button: Record<string, unknown> = {}) => ({
    root: "page",
    elements: {
      page: {
        type: "Page",
        props: { title: "New request", description: null },
        children: ["form"],
      },
      form: {
        type: "Form",
        props: { title: null },
        children: ["title", "send"],
      },
      title: {
        type: "Input",
        props: {
          label: "Title",
          value: { $bindState: "/form/title" },
          placeholder: null,
          type: null,
        },
        children: [],
      },
      send: {
        type: "Button",
        props: { label: "Send", variant: "primary" },
        children: [],
        on: {
          press: {
            action: "submit_request",
            params: {
              title: { $state: "/form/title" },
              details: null,
              team: "design",
              priority: null,
            },
          },
        },
        ...button,
      },
    },
    state: { form: { title: "" } },
  });

  it("validates a whole spec: a form with a bound field and a button that files a request", () => {
    expect(catalog.validate(requestForm()).success).toBe(true);
  });

  it("rejects a spec with a component the catalog doesn't have, or a bad prop", () => {
    expect(
      catalog.validate({
        root: "x",
        elements: { x: { type: "Carousel", props: {}, children: [] } },
      }).success,
    ).toBe(false);
    expect(
      catalog.validate(
        requestForm({ props: { label: "Send", variant: "huge" } }),
      ).success,
    ).toBe(false);
  });
});

describe("withLeftOutProps", () => {
  const page = (elements: Record<string, { type: string; props: object }>) => ({
    root: "page",
    elements: Object.fromEntries(
      Object.entries(elements).map(([key, element]) => [
        key,
        { ...element, children: [] as string[] },
      ]),
    ),
    state: {},
  });

  it("sets each left-out prop that may be null to null, so the page passes the catalog", () => {
    const spec = page({
      page: { type: "Page", props: { title: "Ops" } },
      chart: {
        type: "BarChart",
        props: { title: "By team", data: { $state: "/byTeam" } },
      },
    });
    expect(catalog.validate(spec).success).toBe(false);

    const filled = withLeftOutProps(spec);
    expect(filled.elements.page!.props).toEqual({
      title: "Ops",
      description: null,
    });
    expect(filled.elements.chart!.props).toMatchObject({ unit: null });
    expect(catalog.validate(filled).success).toBe(true);
    // The page it was given is left as it was.
    expect(spec.elements.page!.props).toEqual({ title: "Ops" });
  });

  it("leaves real mistakes for the catalog to refuse", () => {
    for (const spec of [
      // A required prop left out: null isn't a valid title.
      page({ page: { type: "Page", props: { description: null } } }),
      // A wrong value.
      page({ page: { type: "Page", props: { title: 42, description: null } } }),
      // A component WorkBot doesn't have.
      page({ page: { type: "Carousel", props: {} } }),
    ]) {
      expect(catalog.validate(withLeftOutProps(spec)).success).toBe(false);
    }
  });
});
