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

import {
  DETAILS_MAX_LENGTH,
  PRIORITIES,
  RequestDraftSchema,
  type Team,
} from "./request-model.ts";

/** Where submit_request writes its outcome in a view's state, for the page to show. */
export const SUBMISSION_PATH = "/submission";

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

/** A short piece of text: a title, a label, a table cell, an option. */
const Short = z.string().max(200);
/** A sentence or two: a description, a caption, an alert's message. */
const Medium = z.string().max(500);
/** A paragraph. */
const Long = z.string().max(2_000);

/** A label and a number: one bar, point or slice of a chart. */
const DataPoint = z.object({
  label: Short,
  value: z.number(),
});

/**
 * The catalog, with submit_request's team checked against `teams` when it is built with
 * them: the server builds it so, to prompt the model and check its view
 * (`src/lib/generate.ts`, the generate route). The browser's registry, which never
 * prompts a model, builds it without them (`catalog`), and the API checks the team.
 */
export const catalogFor = (teams?: readonly [Team, ...Team[]]) =>
  defineCatalog(schema, {
    components: {
      // Layout
      Page: {
        props: z.object({
          title: Short,
          description: Medium.nullable(),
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
          "Lays its children out in 2 to 4 equal columns; columns is required, the one prop that is never null. Use it for side-by-side cards or metrics; on a phone they stack.",
      },
      Card: {
        props: z.object({
          title: Short.nullable(),
          description: Medium.nullable(),
        }),
        slots: ["default"],
        description:
          "A bordered box with an optional title. Use it to frame one topic: a chart, a table, a form or a group of facts.",
      },

      // Text
      Heading: {
        props: z.object({
          text: Short,
          level: z.number().int().min(2).max(4).nullable(),
        }),
        description:
          "A section heading, level 2 (the default) to 4. The Page's title is the level 1 heading, so never repeat it.",
      },
      Text: {
        props: z.object({
          text: Long,
          muted: z.boolean().nullable(),
        }),
        description:
          "A paragraph of plain text. Use it for explanations and answers; muted for secondary notes such as sources.",
      },

      // Numbers
      Metric: {
        props: z.object({
          label: Short,
          value: z.union([Short, z.number()]),
          change: Short.nullable(),
          tone: Tone.nullable(),
        }),
        description:
          'One headline number with its label, such as open requests (17) or this month\'s spend ("$1,240"). value is shown as given; change is a short note such as "+3 this week". Use a Grid of Metrics for a summary.',
      },
      Progress: {
        props: z.object({
          label: Short,
          value: z.number().min(0).max(100),
          caption: Medium.nullable(),
        }),
        description:
          'A bar filled to value percent (0 to 100), with a label and an optional caption such as "12 of 20 done". Use it for progress toward a goal, not for comparing things.',
      },

      // Labels
      Badge: {
        props: z.object({
          text: Short,
          tone: Tone,
        }),
        description:
          "A short coloured label of one to three words, such as a status or a priority. Tone picks the colour: danger for urgent or failed, warning for at risk, success for done.",
      },
      Alert: {
        props: z.object({
          title: Short,
          message: Medium.nullable(),
          tone: Tone,
        }),
        description:
          "A highlighted message the reader must not miss: a limit, a deadline, a warning or a confirmation. Use at most one or two per view.",
      },

      // Data
      Table: {
        props: z.object({
          caption: Medium.nullable(),
          columns: z
            .array(z.object({ key: Short, label: Short }))
            .min(1)
            .max(8),
          rows: z
            .array(z.record(Short, z.union([Short, z.number(), z.null()])))
            .max(50),
        }),
        description:
          "Rows of records under labelled columns; each row maps a column's key to its cell, using only the keys in columns. Use it for lists of things with several fields, such as requests. At most 8 columns and 50 rows.",
      },
      BarChart: {
        props: z.object({
          title: Short.nullable(),
          data: z.array(DataPoint).min(1).max(24),
          unit: Short.nullable(),
        }),
        description:
          'Bars comparing one number across categories, such as requests per team. unit labels the values (for example "requests" or "$"). Use it when the categories have no order in time.',
      },
      LineChart: {
        props: z.object({
          title: Short.nullable(),
          points: z.array(DataPoint).min(2).max(60),
          unit: Short.nullable(),
        }),
        description:
          "A line through values over time, in order, such as requests per week. Each point's label is its date or period. Use it for trends.",
      },
      PieChart: {
        props: z.object({
          title: Short.nullable(),
          slices: z
            .array(z.object({ label: Short, value: z.number().min(0) }))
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
                date: Short,
                title: Short,
                description: Medium.nullable(),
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
          labels: z.array(Short).min(2).max(6),
        }),
        slots: ["default"],
        description:
          "Two to six tabs that show one panel at a time. Give it exactly one child per label: the panels, in the order of labels, so the first child is the first tab's content. Use it to split a long view into parts.",
      },

      // A form
      Form: {
        props: z.object({
          title: Short.nullable(),
        }),
        slots: ["default"],
        description:
          "Groups the inputs of one form and its Button. Use it with the submit_request action to let the reader file a request.",
      },
      Input: {
        props: z.object({
          label: Short,
          value: Long.nullable(),
          placeholder: Short.nullable(),
          type: z.enum(["text", "email", "number"]).nullable(),
        }),
        description:
          'A one-line text field. Bind value to state with { "$bindState": "/form/<field>" } so the action can read it.',
      },
      Textarea: {
        props: z.object({
          label: Short,
          value: Long.nullable(),
          placeholder: Short.nullable(),
          rows: z.number().int().min(2).max(8).nullable(),
        }),
        description:
          "A multi-line text field for longer answers, such as a request's details. Bind value to state like an Input.",
      },
      Select: {
        props: z.object({
          label: Short,
          value: Long.nullable(),
          options: z
            .array(z.object({ value: Short, label: Short }))
            .min(1)
            .max(20),
        }),
        description:
          "A drop-down to pick one of a fixed set of options, such as a team or a priority. Bind value to state like an Input.",
      },
      Checkbox: {
        props: z.object({
          label: Short,
          checked: z.boolean().nullable(),
        }),
        description:
          "A yes-or-no choice, such as a confirmation. Bind checked to state like an Input's value.",
      },
      Button: {
        props: z.object({
          label: Short,
          variant: z.enum(["primary", "secondary"]).nullable(),
        }),
        events: ["press"],
        description:
          "A button that runs an action when pressed, such as submit_request at the end of a Form. Use primary for the main action, at most one per view.",
      },
    },
    actions: {
      submit_request: {
        // The intake form's rules: a title of 1 to 120 characters, details of at most 2,000.
        params: z.object({
          title: RequestDraftSchema.shape.title,
          details: z.string().trim().max(DETAILS_MAX_LENGTH).nullable(),
          team: teams ? z.enum(teams) : RequestDraftSchema.shape.team,
          priority: z.enum(PRIORITIES).nullable(),
        }),
        description: `Files a request for another team, as the intake form does: a title, optional details, the team${teams ? ` (${teams.join(", ")})` : ""} and a priority (${PRIORITIES.join(", ")}; medium when null). Bind its params to the Form's fields with { "$state": "/form/<field>" } and run it from the Form's Button press. The page checks the request, asks the reader to confirm it, and writes the outcome to ${SUBMISSION_PATH} ({ status: "invalid" | "filed" | "failed", message }), which it shows under the page; a Text may also show { "$state": "${SUBMISSION_PATH}/message" }.`,
      },
    },
  });

/** The catalog without the customer's teams: the browser's registry and the props it fills. */
export const catalog = catalogFor();

/**
 * The page with each left-out prop that may be null set to null. The model sometimes
 * leaves out a nullable prop instead of sending null; the renderer draws such a page, but
 * `catalog.validate` needs every prop, so without this a page that drew could never be
 * edited. Only props a known component declares are filled, and only when null is a valid
 * value: an unknown component or a wrong value still fails validation.
 */
export function withLeftOutProps<
  T extends { elements: Record<string, { type: string; props: object }> },
>(spec: T): T {
  const components = catalog.data.components as Record<
    string,
    { props: z.ZodObject }
  >;
  const elements = Object.fromEntries(
    Object.entries(spec.elements).map(([key, element]) => {
      const shape = Object.hasOwn(components, element.type)
        ? components[element.type]!.props.shape
        : null;
      if (!shape) return [key, element];
      const props: Record<string, unknown> = { ...element.props };
      for (const [name, prop] of Object.entries(shape)) {
        if (props[name] === undefined && prop.safeParse(null).success) {
          props[name] = null;
        }
      }
      return [key, { ...element, props }];
    }),
  );
  return { ...spec, elements };
}
