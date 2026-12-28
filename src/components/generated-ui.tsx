"use client";

import { createStateStore, type Spec } from "@json-render/core";
import {
  ActionProvider,
  defineRegistry,
  JSONUIProvider,
  Renderer,
  useBoundProp,
  useStateStore,
} from "@json-render/react";
import {
  Children,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { accessKeyHeaders } from "@/lib/access-key";
import { catalog, SUBMISSION_PATH, type TONES } from "@/lib/catalog";
import { RequestDraftSchema, type RequestDraft } from "@/lib/request-model";

/**
 * The renderer for generated views: one React component per catalog component, built
 * from the shadcn primitives, with charts drawn in SVG and CSS. `defineRegistry` is typed
 * by the catalog, so a component in one and not the other fails `tsc`.
 *
 * Elements can arrive before the state they read, and the model may leave out a nullable
 * prop, so every component reads its props defensively: lists default to [], so nothing
 * throws while it waits (json-render's per-element error boundary would keep a throwing
 * element hidden even after its data arrives).
 */

type Tone = (typeof TONES)[number];

/** A tone's colours, from the theme, readable in light and dark. */
const TONE_CLASS: Record<Tone, string> = {
  neutral: "bg-muted text-foreground border-border",
  info: "bg-sky-50 text-sky-900 border-sky-200 dark:bg-sky-950/40 dark:text-sky-100 dark:border-sky-900",
  success:
    "bg-emerald-50 text-emerald-900 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-100 dark:border-emerald-900",
  warning:
    "bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/40 dark:text-amber-100 dark:border-amber-900",
  danger:
    "bg-red-50 text-red-900 border-red-200 dark:bg-red-950/40 dark:text-red-100 dark:border-red-900",
};

/** Chart colours, cycled per bar or slice. */
const CHART_COLORS = [
  "var(--color-sky-500)",
  "var(--color-emerald-500)",
  "var(--color-amber-500)",
  "var(--color-violet-500)",
  "var(--color-rose-500)",
  "var(--color-teal-500)",
  "var(--color-orange-500)",
  "var(--color-slate-500)",
];

const GAP = { sm: "gap-2", md: "gap-4", lg: "gap-6" } as const;
const COLUMNS = {
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
} as const;

/** A list prop, or [] while it hasn't arrived (or the model sent something else). */
function list<T>(value: T[] | null | undefined): T[] {
  return Array.isArray(value) ? value : [];
}

/** A number for display, with thousands separators. */
function formatNumber(value: number): string {
  return value.toLocaleString("en-US");
}

type Point = { label: string; value: number };

/** Horizontal bars, each as wide as its share of the largest value. */
function Bars({ data, unit }: { data: Point[]; unit: string | null }) {
  const max = Math.max(1, ...data.map((point) => point.value));
  return (
    <ul className="flex flex-col gap-2" aria-label="Bar chart">
      {data.map((point, index) => (
        <li
          key={`${point.label}-${index}`}
          className="grid grid-cols-[8rem_1fr_auto] items-center gap-3 text-sm"
        >
          <span className="truncate text-muted-foreground">{point.label}</span>
          <span className="h-3 rounded-sm bg-muted">
            <span
              className="block h-3 rounded-sm"
              style={{
                width: `${(Math.max(0, point.value) / max) * 100}%`,
                background: CHART_COLORS[index % CHART_COLORS.length],
              }}
            />
          </span>
          <span className="tabular-nums">
            {formatNumber(point.value)}
            {unit ? ` ${unit}` : ""}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * A line through the points, in a 100×40 box, named by the title, with the first and
 * last labels on screen and every point in a list for screen readers. One point is a
 * dot in the middle; none says "No data".
 */
function Line({
  title,
  points,
  unit,
}: {
  title: string | null;
  points: Point[];
  unit: string | null;
}) {
  if (points.length === 0) {
    return <p className="text-sm text-muted-foreground">No data</p>;
  }
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const span = Math.max(1, Math.max(...values) - min);
  const path = points
    .map((point, index) => {
      // Unused for one point, which is drawn as a dot (and would divide by zero).
      const x = (index / Math.max(1, points.length - 1)) * 100;
      const y = 38 - ((point.value - min) / span) * 36;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  const shown = (point: Point) =>
    `${point.label}: ${formatNumber(point.value)}${unit ? ` ${unit}` : ""}`;
  const ends =
    points.length === 1 ? [points[0]!] : [points[0]!, points.at(-1)!];
  return (
    <figure className="flex flex-col gap-1">
      <svg
        viewBox="0 0 100 40"
        preserveAspectRatio="none"
        className="h-40 w-full"
        role="img"
        aria-label={title || "Line chart"}
      >
        {points.length === 1 ? (
          // A zero-length line with round caps: a dot that stays round when stretched.
          <line
            x1={50}
            y1={20}
            x2={50}
            y2={20}
            stroke={CHART_COLORS[0]}
            strokeWidth={8}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : (
          <polyline
            points={path}
            fill="none"
            stroke={CHART_COLORS[0]}
            strokeWidth={1.5}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <figcaption
        className="flex justify-between text-xs text-muted-foreground"
        aria-hidden="true"
      >
        {ends.map((point, index) => (
          <span key={index}>{shown(point)}</span>
        ))}
      </figcaption>
      <ul className="sr-only">
        {points.map((point, index) => (
          <li key={`${point.label}-${index}`}>{shown(point)}</li>
        ))}
      </ul>
    </figure>
  );
}

/** A donut of the slices, drawn as dashed circle strokes, with a legend. */
function Donut({ slices }: { slices: Point[] }) {
  const total = slices.reduce(
    (sum, slice) => sum + Math.max(0, slice.value),
    0,
  );
  const circumference = 2 * Math.PI * 15.9155;
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg
        viewBox="0 0 42 42"
        className="size-40 -rotate-90"
        role="img"
        aria-label="Pie chart"
      >
        <circle
          cx="21"
          cy="21"
          r="15.9155"
          fill="none"
          stroke="var(--color-muted)"
          strokeWidth="6"
        />
        {total > 0 &&
          slices.map((slice, index) => {
            const length = (Math.max(0, slice.value) / total) * circumference;
            const dash = (
              <circle
                key={`${slice.label}-${index}`}
                cx="21"
                cy="21"
                r="15.9155"
                fill="none"
                stroke={CHART_COLORS[index % CHART_COLORS.length]}
                strokeWidth="6"
                strokeDasharray={`${length} ${circumference - length}`}
                strokeDashoffset={-offset}
              />
            );
            offset += length;
            return dash;
          })}
      </svg>
      <ul className="flex flex-col gap-1 text-sm">
        {slices.map((slice, index) => (
          <li
            key={`${slice.label}-${index}`}
            className="flex items-center gap-2"
          >
            <span
              className="size-3 rounded-sm"
              style={{ background: CHART_COLORS[index % CHART_COLORS.length] }}
            />
            <span>{slice.label}</span>
            <span className="tabular-nums text-muted-foreground">
              {formatNumber(slice.value)}
              {total > 0
                ? ` (${Math.round((Math.max(0, slice.value) / total) * 100)}%)`
                : ""}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Tabs in controlled mode: one label per child panel, in order. */
function GeneratedTabs({
  labels,
  children,
}: {
  labels: string[];
  children?: ReactNode;
}) {
  const panels = Children.toArray(children);
  const [active, setActive] = useState("0");
  return (
    <Tabs value={active} onValueChange={(value) => setActive(String(value))}>
      <TabsList>
        {labels.map((label, index) => (
          <TabsTrigger key={`${label}-${index}`} value={String(index)}>
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {labels.map((label, index) => (
        <TabsContent
          key={`${label}-${index}`}
          value={String(index)}
          className="pt-4"
        >
          {panels[index] ?? null}
        </TabsContent>
      ))}
    </Tabs>
  );
}

/** A form field's label and control, with an id that ties them. */
function Field({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

/** An id for a form control, from its binding path or its label. */
function controlId(binding: string | undefined, label: string): string {
  return `field-${(binding ?? label).replace(/[^a-zA-Z0-9]+/g, "-")}`;
}

/** How long after a Button click an action still counts as pressed, in milliseconds. */
const PRESS_WINDOW_MS = 2_000;

/** When a generated Button was last clicked by the reader, or 0. */
let lastPress = 0;

/** Records a real click on a generated Button. */
function recordPress() {
  lastPress = Date.now();
}

/**
 * Uses up the last click: true only when the reader clicked a Button just now. An action
 * fired any other way (a state watcher, a spec that streamed in) finds no click.
 */
function takePress(): boolean {
  const pressed = lastPress > 0 && Date.now() - lastPress <= PRESS_WINDOW_MS;
  lastPress = 0;
  return pressed;
}

/**
 * Files a checked request through the requests API, with the access key the reader
 * entered for the page. Answers null when it was filed, or the reason it wasn't.
 */
async function fileRequest(
  request: RequestDraft,
  assistant: string,
): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch("/api/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...accessKeyHeaders() },
      body: JSON.stringify(request),
    });
  } catch {
    return `${assistant} couldn't be reached. Try again.`;
  }
  if (response.ok) return null;
  if (response.status === 401) {
    return "The access key is missing or wrong. Enter it again and retry.";
  }
  if (response.status === 429) {
    return "You reached the hourly limit. Try again later.";
  }
  if (response.status === 400) {
    return `${assistant} refused the request's fields. Check them and try again.`;
  }
  return "The request couldn't be filed. Try again.";
}

export const { registry } = defineRegistry(catalog, {
  components: {
    Page: ({ props, children }) => (
      <section className="flex flex-col gap-6">
        <header>
          <h2 className="text-2xl font-semibold tracking-tight">
            {props.title}
          </h2>
          {props.description && (
            <p className="mt-1 text-sm text-muted-foreground">
              {props.description}
            </p>
          )}
        </header>
        {children}
      </section>
    ),
    Stack: ({ props, children }) => (
      <div
        className={`flex ${props.direction === "horizontal" ? "flex-row flex-wrap items-start" : "flex-col"} ${GAP[props.gap ?? "md"]}`}
      >
        {children}
      </div>
    ),
    Grid: ({ props, children }) => (
      <div
        className={`grid grid-cols-1 ${COLUMNS[(props.columns as 2 | 3 | 4) ?? 2] ?? COLUMNS[2]} ${GAP[props.gap ?? "md"]}`}
      >
        {children}
      </div>
    ),
    Card: ({ props, children }) => (
      <Card>
        {(props.title || props.description) && (
          <CardHeader>
            {props.title && <CardTitle>{props.title}</CardTitle>}
            {props.description && (
              <CardDescription>{props.description}</CardDescription>
            )}
          </CardHeader>
        )}
        <CardContent className="flex flex-col gap-4">{children}</CardContent>
      </Card>
    ),
    Heading: ({ props }) => {
      const level = props.level ?? 2;
      const Tag = (level >= 4 ? "h5" : level === 3 ? "h4" : "h3") as "h3";
      return (
        <Tag
          className={
            level >= 3 ? "text-base font-semibold" : "text-lg font-semibold"
          }
        >
          {props.text}
        </Tag>
      );
    },
    Text: ({ props }) => (
      <p
        className={props.muted ? "text-sm text-muted-foreground" : "leading-7"}
      >
        {props.text}
      </p>
    ),
    Metric: ({ props }) => (
      <Card
        className={props.tone ? `border ${TONE_CLASS[props.tone]}` : undefined}
      >
        <CardContent className="flex flex-col gap-1">
          <span className="text-sm text-muted-foreground">{props.label}</span>
          <span className="text-3xl font-semibold tabular-nums">
            {typeof props.value === "number"
              ? formatNumber(props.value)
              : (props.value ?? "–")}
          </span>
          {props.change && (
            <span className="text-xs text-muted-foreground">
              {props.change}
            </span>
          )}
        </CardContent>
      </Card>
    ),
    Progress: ({ props }) => (
      <div className="flex flex-col gap-1">
        <div className="flex justify-between text-sm">
          <span>{props.label}</span>
          <span className="tabular-nums text-muted-foreground">
            {Math.round(props.value ?? 0)}%
          </span>
        </div>
        <Progress
          value={Math.min(100, Math.max(0, props.value ?? 0))}
          aria-label={props.label}
        />
        {props.caption && (
          <span className="text-xs text-muted-foreground">{props.caption}</span>
        )}
      </div>
    ),
    Badge: ({ props }) => (
      <span
        className={`inline-flex w-fit items-center rounded-md border px-2 py-0.5 text-xs font-medium ${TONE_CLASS[props.tone ?? "neutral"]}`}
      >
        {props.text}
      </span>
    ),
    Alert: ({ props }) => (
      <Alert
        className={`border ${TONE_CLASS[props.tone ?? "info"]}`}
        role={props.tone === "danger" ? "alert" : "status"}
      >
        <AlertTitle>{props.title}</AlertTitle>
        {props.message && <AlertDescription>{props.message}</AlertDescription>}
      </Alert>
    ),
    Table: ({ props }) => {
      const columns = list(props.columns);
      const rows = list(props.rows);
      return (
        <Table>
          {props.caption && <TableCaption>{props.caption}</TableCaption>}
          <TableHeader>
            <TableRow>
              {columns.map((column) => (
                <TableHead key={column.key}>{column.label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, index) => (
              <TableRow key={index}>
                {columns.map((column) => (
                  <TableCell key={column.key}>
                    {row?.[column.key] === null ||
                    row?.[column.key] === undefined
                      ? ""
                      : String(row[column.key])}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
    },
    BarChart: ({ props }) => (
      <figure className="flex flex-col gap-3">
        {props.title && (
          <figcaption className="text-sm font-medium">{props.title}</figcaption>
        )}
        <Bars data={list(props.data)} unit={props.unit ?? null} />
      </figure>
    ),
    LineChart: ({ props }) => (
      <div className="flex flex-col gap-3">
        {props.title && <p className="text-sm font-medium">{props.title}</p>}
        <Line
          title={props.title ?? null}
          points={list(props.points)}
          unit={props.unit ?? null}
        />
      </div>
    ),
    PieChart: ({ props }) => (
      <div className="flex flex-col gap-3">
        {props.title && <p className="text-sm font-medium">{props.title}</p>}
        <Donut slices={list(props.slices)} />
      </div>
    ),
    Timeline: ({ props }) => (
      <ol className="relative flex flex-col gap-4 border-l border-border pl-6">
        {list(props.items).map((item, index) => (
          <li key={`${item.date}-${index}`} className="relative">
            <span className="absolute top-1.5 -left-[1.85rem] size-2.5 rounded-full bg-primary" />
            <p className="text-xs text-muted-foreground">{item.date}</p>
            <p className="font-medium">{item.title}</p>
            {item.description && (
              <p className="text-sm text-muted-foreground">
                {item.description}
              </p>
            )}
          </li>
        ))}
      </ol>
    ),
    Tabs: ({ props, children }) => (
      <GeneratedTabs labels={list(props.labels)}>{children}</GeneratedTabs>
    ),
    Form: ({ props, children }) => (
      <form
        className="flex flex-col gap-4"
        aria-label={props.title ?? "Form"}
        onSubmit={(event) => event.preventDefault()}
      >
        {props.title && (
          <h3 className="text-lg font-semibold">{props.title}</h3>
        )}
        {children}
      </form>
    ),
    Input: ({ props, bindings }) => {
      const [value, setValue] = useBoundProp<string>(
        props.value ?? undefined,
        bindings?.value,
      );
      const id = controlId(bindings?.value, props.label);
      return (
        <Field id={id} label={props.label}>
          <Input
            id={id}
            type={props.type ?? "text"}
            placeholder={props.placeholder ?? undefined}
            value={value ?? ""}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
      );
    },
    Textarea: ({ props, bindings }) => {
      const [value, setValue] = useBoundProp<string>(
        props.value ?? undefined,
        bindings?.value,
      );
      const id = controlId(bindings?.value, props.label);
      return (
        <Field id={id} label={props.label}>
          <Textarea
            id={id}
            rows={props.rows ?? 4}
            placeholder={props.placeholder ?? undefined}
            value={value ?? ""}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
      );
    },
    Select: ({ props, bindings }) => {
      const [value, setValue] = useBoundProp<string>(
        props.value ?? undefined,
        bindings?.value,
      );
      const id = controlId(bindings?.value, props.label);
      return (
        <Field id={id} label={props.label}>
          <NativeSelect
            id={id}
            value={value ?? ""}
            onChange={(event) => setValue(event.target.value)}
          >
            <NativeSelectOption value="" disabled>
              Choose…
            </NativeSelectOption>
            {list(props.options).map((option) => (
              <NativeSelectOption key={option.value} value={option.value}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      );
    },
    Checkbox: ({ props, bindings }) => {
      const [checked, setChecked] = useBoundProp<boolean>(
        props.checked ?? undefined,
        bindings?.checked,
      );
      const id = controlId(bindings?.checked, props.label);
      return (
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="checkbox"
            className="size-4 accent-primary"
            checked={checked ?? false}
            onChange={(event) => setChecked(event.target.checked)}
          />
          <Label htmlFor={id}>{props.label}</Label>
        </div>
      );
    },
    Button: ({ props, emit }) => (
      <Button
        type="button"
        variant={props.variant === "secondary" ? "outline" : "default"}
        className="w-fit"
        onClick={() => {
          recordPress();
          emit("press");
        }}
      >
        {props.label}
      </Button>
    ),
  },
  actions: {
    // Filed through RequestActions' handler, which checks the request and asks the
    // reader to confirm it first.
    submit_request: async () => {
      throw new Error("submit_request runs through RequestActions.");
    },
  },
});

/**
 * The spec without element `watch` fields: a watcher runs an action whenever state
 * changes, with no press, so a generated page could act on its own. WorkBot's views
 * act only on a Button press.
 */
function withoutWatchers(spec: Spec | null): Spec | null {
  if (!spec) return spec;
  const elements = Object.fromEntries(
    Object.entries(spec.elements ?? {}).map(([key, element]) => {
      if (!element || !("watch" in element)) return [key, element];
      const copy: Record<string, unknown> = { ...element };
      delete copy.watch;
      return [key, copy];
    }),
  ) as Spec["elements"];
  return { ...spec, elements };
}

/** The state key submit_request's outcome lives under. */
const SUBMISSION_KEY = SUBMISSION_PATH.slice(1);

/**
 * The spec's state without the submission outcome: only WorkBot writes that, so a
 * generated page can't start with a made-up one.
 */
function pageState(state: Spec["state"]): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...(state ?? {}) };
  delete copy[SUBMISSION_KEY];
  return copy;
}

/** What became of the last submit_request, copied to the page's state at SUBMISSION_PATH. */
export type Submission =
  | { status: "invalid"; message: string; errors: Record<string, string> }
  | { status: "confirming"; message: string }
  | { status: "filing"; message: string }
  | { status: "filed"; message: string; title: string }
  | { status: "failed"; message: string };

/**
 * The action's params as a request, checked with the intake form's rules. A null the
 * model sent for an optional field reads as left out.
 */
export function parseSubmission(
  params: Record<string, unknown> | undefined,
):
  | { success: true; request: RequestDraft }
  | { success: false; errors: Record<string, string> } {
  const optional = (value: unknown) => (value === null ? undefined : value);
  const result = RequestDraftSchema.safeParse({
    title: params?.title ?? "",
    details: optional(params?.details),
    team: params?.team,
    priority: optional(params?.priority),
  });
  if (result.success) return { success: true, request: result.data };
  const errors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const field = String(issue.path[0] ?? "request");
    errors[field] ??= issue.message;
  }
  return { success: false, errors };
}

/** Each state key's JSON, to tell which keys changed. */
function snapshot(state: Record<string, unknown>): Map<string, string> {
  return new Map(
    Object.entries(state).map(([key, value]) => [key, JSON.stringify(value)]),
  );
}

/**
 * The page's actions. Handlers need the state store, which exists only inside the
 * provider, so this component builds them with useStateStore and hands them to an
 * ActionProvider around the page. submit_request runs only on a Button press, and not
 * while a request is being filed: it checks the form's values with the intake form's
 * rules, and either reports what to fix or asks the reader to confirm the exact request.
 * Each outcome shows under the page from this component's own state, which a generated
 * page can't write, and is copied to SUBMISSION_PATH so the page can show it too.
 */
function RequestActions({
  children,
  assistant,
}: {
  children: ReactNode;
  assistant: string;
}) {
  const { set } = useStateStore();
  // The handlers are built once (ActionProvider keeps its first ones); they write
  // through the latest setter.
  const write = useRef(set);
  useEffect(() => {
    write.current = set;
  }, [set]);
  const filing = useRef(false);
  const [pending, setPending] = useState<RequestDraft | null>(null);
  const [outcome, setOutcome] = useState<Submission | null>(null);
  const [report] = useState(() => (submission: Submission | null) => {
    setOutcome(submission);
    write.current(SUBMISSION_PATH, submission ?? undefined);
  });
  const [handlers] = useState(() => ({
    submit_request: async (params: Record<string, unknown>) => {
      if (!takePress()) {
        throw new Error(
          "A request is filed only when the reader presses its button.",
        );
      }
      // One request at a time: a press while one is being filed does nothing.
      if (filing.current) return;
      const parsed = parseSubmission(params);
      if (!parsed.success) {
        setPending(null);
        report({
          status: "invalid",
          message: "Fix the form before filing it.",
          errors: parsed.errors,
        });
        return;
      }
      report({
        status: "confirming",
        message: "Check the request, then file it.",
      });
      setPending(parsed.request);
    },
  }));

  async function confirm() {
    if (!pending || filing.current) return;
    const request = pending;
    filing.current = true;
    setPending(null);
    report({ status: "filing", message: "Filing the request…" });
    try {
      const failure = await fileRequest(request, assistant);
      report(
        failure === null
          ? {
              status: "filed",
              message: `Filed "${request.title}". It is on the Requests page.`,
              title: request.title,
            }
          : { status: "failed", message: failure },
      );
    } finally {
      filing.current = false;
    }
  }

  function cancel() {
    setPending(null);
    report(null);
  }

  return (
    <ActionProvider handlers={handlers}>
      {children}
      {pending && (
        <div
          role="dialog"
          aria-label="File this request?"
          className="mt-6 flex flex-col gap-3 rounded-lg border border-border bg-muted/40 p-4"
        >
          <p className="font-medium">File this request?</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Title</dt>
            <dd>{pending.title}</dd>
            <dt className="text-muted-foreground">Team</dt>
            <dd>{pending.team}</dd>
            <dt className="text-muted-foreground">Priority</dt>
            <dd>{pending.priority}</dd>
            {pending.details && (
              <>
                <dt className="text-muted-foreground">Details</dt>
                <dd className="whitespace-pre-wrap">{pending.details}</dd>
              </>
            )}
          </dl>
          <div className="flex gap-2">
            <Button type="button" onClick={() => void confirm()}>
              File request
            </Button>
            <Button type="button" variant="ghost" onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {outcome && <SubmissionStatus submission={outcome} />}
    </ActionProvider>
  );
}

const FIELD_LABEL: Record<string, string> = {
  title: "Title",
  details: "Details",
  team: "Team",
  priority: "Priority",
};

/** The last submission's outcome, under the page. */
function SubmissionStatus({ submission }: { submission: Submission }) {
  if (submission.status === "confirming") return null;
  const problem =
    submission.status === "invalid" || submission.status === "failed";
  return (
    <div
      role={problem ? "alert" : "status"}
      className={`mt-4 rounded-lg border p-3 text-sm ${TONE_CLASS[problem ? "danger" : submission.status === "filed" ? "success" : "neutral"]}`}
    >
      <p>{submission.message}</p>
      {submission.status === "invalid" && (
        <ul className="mt-1 list-disc pl-5">
          {Object.entries(submission.errors).map(([field, message]) => (
            <li key={field}>
              {FIELD_LABEL[field] ?? field}: {message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Renders a generated view. It owns its state store, created once, and on each spec
 * change copies into it only the state keys whose value changed (a clone of each), and
 * clears keys an edit removed: state that streams in after the element that reads it
 * still shows, a patch that changes an array in place is not missed, and what the reader
 * typed into other fields isn't overwritten. Values typed into bound fields live in the
 * same store, so other elements can read them.
 *
 * A form's submit_request files nothing until the reader presses its Button and then
 * confirms the exact request shown (see RequestActions); element watchers are stripped,
 * so a page can't act on its own.
 */
export function GeneratedUI({
  spec,
  loading = false,
  assistant,
}: {
  spec: Spec | null;
  loading?: boolean;
  /** The assistant's name, from the served customer's file. */
  assistant: string;
}) {
  const [store] = useState(() =>
    createStateStore(structuredClone(pageState(spec?.state))),
  );
  const synced = useRef<Map<string, string>>(snapshot(pageState(spec?.state)));
  const safeSpec = useMemo(() => withoutWatchers(spec), [spec]);

  useEffect(() => {
    const state = pageState(spec?.state);
    const next = snapshot(state);
    const updates: Record<string, unknown> = {};
    for (const [key, json] of next) {
      if (synced.current.get(key) !== json) {
        updates[`/${key}`] = structuredClone(state[key]);
      }
    }
    for (const key of synced.current.keys()) {
      if (!next.has(key)) updates[`/${key}`] = undefined;
    }
    synced.current = next;
    if (Object.keys(updates).length > 0) store.update(updates);
  }, [spec, store]);

  return (
    <JSONUIProvider registry={registry} store={store}>
      <RequestActions assistant={assistant}>
        <Renderer spec={safeSpec} registry={registry} loading={loading} />
      </RequestActions>
    </JSONUIProvider>
  );
}
