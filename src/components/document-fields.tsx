import { Badge } from "@/components/ui/badge";
import {
  ChangeSchema,
  documentSchemas,
  type DocumentKind,
} from "@/lib/document-model";
import { customer } from "@/lib/customer";

/** The words a field's name reads as: "issueDate" is "Issue date". */
export function fieldLabel(field: string): string {
  const words = field.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A plain value as text: null is a dash, a number keeps its decimals. */
function plain(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return value.toLocaleString("en-US");
  return String(value);
}

/** One object (a line, a form field, a salary) as "label: value" parts on one line. */
function inline(value: Record<string, unknown>): string {
  // A form field reads best as "Label: value".
  if ("label" in value && "value" in value) {
    return `${plain(value.label)}: ${plain(value.value)}`;
  }
  return Object.entries(value)
    .filter(([, part]) => part !== null && part !== undefined)
    .map(([key, part]) => `${fieldLabel(key)}: ${plain(part)}`)
    .join(" · ");
}

/**
 * A tracked change the way Word shows it: inserted text underlined, deleted text struck
 * through, each named for a screen reader, which reads neither style.
 */
function Change({
  kind,
  text,
}: {
  kind: "insertion" | "deletion";
  text: string;
}) {
  return kind === "insertion" ? (
    <ins className="underline decoration-emerald-600 underline-offset-2">
      <span className="sr-only">Inserted: </span>
      {text}
    </ins>
  ) : (
    <del className="line-through decoration-destructive">
      <span className="sr-only">Deleted: </span>
      {text}
    </del>
  );
}

/** A contract's tracked changes, each as Word shows it. */
function Changes({ value }: { value: unknown }) {
  const parsed = ChangeSchema.array().safeParse(value);
  // A record that is not a list of changes still shows, as any other value.
  if (!parsed.success) return <Value value={value} />;
  const changes = parsed.data;
  if (changes.length === 0)
    return <span className="text-muted-foreground">None</span>;
  return (
    <ul className="flex flex-col gap-0.5">
      {changes.map((change, index) => (
        <li key={index} className="break-words">
          <Change {...change} />
        </li>
      ))}
    </ul>
  );
}

function Value({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    if (value.length === 0)
      return <span className="text-muted-foreground">None</span>;
    return (
      <ul className="flex flex-col gap-0.5">
        {value.map((item, index) => (
          <li key={index} className="break-words">
            {item !== null && typeof item === "object"
              ? inline(item as Record<string, unknown>)
              : plain(item)}
          </li>
        ))}
      </ul>
    );
  }
  if (value !== null && typeof value === "object") {
    return (
      <span className="break-words">
        {inline(value as Record<string, unknown>)}
      </span>
    );
  }
  return <span className="break-words">{plain(value)}</span>;
}

/**
 * A document's record, field by field in its kind's order, as a description list; a
 * field WorkBot is unsure of (in `review`) gets a Check badge, with its confidence in
 * the badge's title and in screen-reader text inside it. Shown under Documents on a request's page.
 */
export function DocumentFields({
  type,
  data,
  confidence,
  review,
}: {
  type: DocumentKind;
  data: Record<string, unknown>;
  confidence: Record<string, number>;
  review: string[];
}) {
  const fields = Object.keys(documentSchemas[type].shape);
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_1fr]">
      {fields.map((field) => {
        const check = review.includes(field);
        const score = confidence[field];
        const sure =
          score === undefined
            ? "no confidence given"
            : `${customer.assistant} is ${Math.round(score * 100)}% sure`;
        return (
          <div key={field} className="contents">
            <dt className="flex items-start gap-2 font-medium">
              {fieldLabel(field)}
              {check ? (
                <Badge
                  variant="destructive"
                  title={
                    score === undefined
                      ? `${customer.assistant} gave no confidence for this field`
                      : sure
                  }
                >
                  Check
                  <span className="sr-only">{`, ${sure}`}</span>
                </Badge>
              ) : null}
            </dt>
            <dd className="min-w-0">
              {type === "contract" && field === "changes" ? (
                <Changes value={data[field]} />
              ) : (
                <Value value={data[field]} />
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
