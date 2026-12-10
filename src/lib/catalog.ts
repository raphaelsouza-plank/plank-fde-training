/**
 * The components and actions WorkBot's model may use to build a view, as a json-render
 * catalog. It is the contract between the prompt and the renderer: `catalog.prompt()`
 * tells the model what exists, and the renderer's `defineRegistry(catalog, …)` is typed
 * by it, so a component in one and not the other fails `tsc`.
 *
 * The model reads every description and prop, so descriptions say when to use each
 * component and props stay narrow. Props are nullable, not optional: the model sends
 * every prop, with null where there is nothing, so a missing prop is always a mistake.
 *
 * Relative `.ts` imports, so plain Node can load this module and print the prompt.
 */
import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";

import { PRIORITIES, TEAMS } from "./request-model.ts";

/** The tone of a badge, an alert or a metric: its colour and how urgent it reads. */
export const TONES = [
  "neutral",
  "info",
  "success",
  "warning",
  "danger",
] as const;
const Tone = z.enum(TONES);

const Gap = z.enum(["sm", "md", "lg"]);

/** A label and a number: one bar, point or slice of a chart. */
const DataPoint = z.object({
  label: z.string(),
  value: z.number(),
});

export const catalog = defineCatalog(schema, {
  components: {
    // Layout
    Page: {
      props: z.object({
        title: z.string(),
        description: z.string().nullable(),
      }),
      slots: ["default"],
      description:
        "The outermost container of a view, with its title. Use exactly one, as the root; everything else goes inside it.",
    },
    Stack: {
      props: z.object({
        direction: z.enum(["vertical", "horizontal"]).nullable(),
        gap: Gap.nullable(),
      }),
      slots: ["default"],
      description:
        "Lays its children out in a column (vertical, the default) or a row. Use it to group things that belong together in order.",
    },
    Grid: {
      props: z.object({
        columns: z.number().int().min(2).max(4),
        gap: Gap.nullable(),
      }),
      slots: ["default"],
      description:
        "Lays its children out in 2 to 4 equal columns. Use it for side-by-side cards or metrics; on a phone they stack.",
    },
    Card: {
      props: z.object({
        title: z.string().nullable(),
        description: z.string().nullable(),
      }),
      slots: ["default"],
      description:
        "A bordered box with an optional title. Use it to frame one topic: a chart, a table, a form or a group of facts.",
    },

    // Text
    Heading: {
      props: z.object({
        text: z.string(),
        level: z.number().int().min(2).max(4).nullable(),
      }),
      description:
        "A section heading, level 2 (the default) to 4. The Page's title is the level 1 heading, so never repeat it.",
    },
    Text: {
      props: z.object({
        text: z.string(),
        muted: z.boolean().nullable(),
      }),
      description:
        "A paragraph of plain text. Use it for explanations and answers; muted for secondary notes such as sources.",
    },

    // Numbers
    Metric: {
      props: z.object({
        label: z.string(),
        value: z.union([z.string(), z.number()]),
        change: z.string().nullable(),
        tone: Tone.nullable(),
      }),
      description:
        'One headline number with its label, such as open requests (17) or this month\'s spend ("$1,240"). value is shown as given; change is a short note such as "+3 this week". Use a Grid of Metrics for a summary.',
    },
    Progress: {
      props: z.object({
        label: z.string(),
        value: z.number().min(0).max(100),
        caption: z.string().nullable(),
      }),
      description:
        'A bar filled to value percent (0 to 100), with a label and an optional caption such as "12 of 20 done". Use it for progress toward a goal, not for comparing things.',
    },

    // Labels
    Badge: {
      props: z.object({
        text: z.string(),
        tone: Tone,
      }),
      description:
        "A short coloured label of one to three words, such as a status or a priority. Tone picks the colour: danger for urgent or failed, warning for at risk, success for done.",
    },
    Alert: {
      props: z.object({
        title: z.string(),
        message: z.string().nullable(),
        tone: Tone,
      }),
      description:
        "A highlighted message the reader must not miss: a limit, a deadline, a warning or a confirmation. Use at most one or two per view.",
    },

    // Data
    Table: {
      props: z.object({
        caption: z.string().nullable(),
        columns: z
          .array(z.object({ key: z.string(), label: z.string() }))
          .min(1)
          .max(8),
        rows: z
          .array(
            z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
          )
          .max(50),
      }),
      description:
        "Rows of records under labelled columns; each row maps a column's key to its cell. Use it for lists of things with several fields, such as requests. At most 8 columns and 50 rows.",
    },
    BarChart: {
      props: z.object({
        title: z.string().nullable(),
        data: z.array(DataPoint).min(1).max(24),
        unit: z.string().nullable(),
      }),
      description:
        'Bars comparing one number across categories, such as requests per team. unit labels the values (for example "requests" or "$"). Use it when the categories have no order in time.',
    },
    LineChart: {
      props: z.object({
        title: z.string().nullable(),
        points: z.array(DataPoint).min(2).max(60),
        unit: z.string().nullable(),
      }),
      description:
        "A line through values over time, in order, such as requests per week. Each point's label is its date or period. Use it for trends.",
    },
    PieChart: {
      props: z.object({
        title: z.string().nullable(),
        slices: z
          .array(z.object({ label: z.string(), value: z.number().min(0) }))
          .min(2)
          .max(8),
      }),
      description:
        "Slices showing how a whole splits into 2 to 8 parts, such as requests by status. Use it only when the parts add up to a meaningful whole.",
    },
    Timeline: {
      props: z.object({
        items: z
          .array(
            z.object({
              date: z.string(),
              title: z.string(),
              description: z.string().nullable(),
            }),
          )
          .min(1)
          .max(20),
      }),
      description:
        "Events in order, each with a date, a title and an optional note, such as the history of a request. Use it when the order of what happened matters.",
    },
    Tabs: {
      props: z.object({
        labels: z.array(z.string()).min(2).max(6),
      }),
      slots: ["default"],
      description:
        "Two to six tabs that show one panel at a time. Its children are the panels, in the order of labels: the first child is the first tab's content. Use it to split a long view into parts.",
    },

    // A form
    Form: {
      props: z.object({
        title: z.string().nullable(),
      }),
      slots: ["default"],
      description:
        "Groups the inputs of one form and its Button. Use it with the submit_request action to let the reader file a request.",
    },
    Input: {
      props: z.object({
        label: z.string(),
        value: z.string().nullable(),
        placeholder: z.string().nullable(),
        type: z.enum(["text", "email", "number"]).nullable(),
      }),
      description:
        'A one-line text field. Bind value to state with { "$bindState": "/form/<field>" } so the action can read it.',
    },
    Textarea: {
      props: z.object({
        label: z.string(),
        value: z.string().nullable(),
        placeholder: z.string().nullable(),
        rows: z.number().int().min(2).max(8).nullable(),
      }),
      description:
        "A multi-line text field for longer answers, such as a request's details. Bind value to state like an Input.",
    },
    Select: {
      props: z.object({
        label: z.string(),
        value: z.string().nullable(),
        options: z
          .array(z.object({ value: z.string(), label: z.string() }))
          .min(1)
          .max(20),
      }),
      description:
        "A drop-down to pick one of a fixed set of options, such as a team or a priority. Bind value to state like an Input.",
    },
    Checkbox: {
      props: z.object({
        label: z.string(),
        checked: z.boolean().nullable(),
      }),
      description:
        "A yes-or-no choice, such as a confirmation. Bind checked to state like an Input's value.",
    },
    Button: {
      props: z.object({
        label: z.string(),
        variant: z.enum(["primary", "secondary"]).nullable(),
      }),
      events: ["press"],
      description:
        "A button that runs an action when pressed, such as submit_request at the end of a Form. Use primary for the main action, at most one per view.",
    },
  },
  actions: {
    submit_request: {
      params: z.object({
        title: z.string(),
        details: z.string().nullable(),
        team: z.enum(TEAMS),
        priority: z.enum(PRIORITIES).nullable(),
      }),
      description: `Files a request for another team, as the intake form does: a title, optional details, the team (${TEAMS.join(", ")}) and a priority (${PRIORITIES.join(", ")}; medium when null). Bind its params to the Form's fields with { "$state": "/form/<field>" } and run it from the Form's Button press.`,
    },
  },
});
