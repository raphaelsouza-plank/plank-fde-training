import { z } from "zod";

/**
 * An entity's description: a kind of record WorkBot stores, written in
 * `content/entities/<name>.json` and turned into its table, module, API route, admin
 * page and test by `pnpm generate` (`entity-generator.ts`). Only this schema decides
 * what a description may say; anything else is refused with its file and the reason.
 */

/**
 * A lowercase name, a letter then letters and digits, words joined by one `_`, at most
 * 40: it names a table, a column, a file, a path and a type (`work_sites` → `WorkSites`).
 */
const NAME = /^(?=.{1,40}$)[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/**
 * Postgres's reserved words, which can't name a table or a column unquoted (and the
 * generated SQL doesn't quote): `order`, `user`, `group`, `default`…
 */
const SQL_RESERVED = new Set(
  (
    "all analyse analyze and any array as asc asymmetric authorization binary both case " +
    "cast check collate collation column concurrently constraint create cross " +
    "current_catalog current_date current_role current_schema current_time " +
    "current_timestamp current_user default deferrable desc distinct do else end except " +
    "false fetch for foreign freeze from full grant group having ilike in initially " +
    "inner intersect into is isnull join lateral leading left like limit localtime " +
    "localtimestamp natural not notnull null offset on only or order outer overlaps " +
    "placing primary references returning right select session_user similar some " +
    "symmetric system_user table tablesample then to trailing true union unique user " +
    "using variadic verbose when where window with"
  ).split(" "),
);

/** Whether a file's name could be a description's, `<name>.json` with a name as above. */
export const isDescriptionFile = (file: string) =>
  file.endsWith(".json") && NAME.test(file.slice(0, -".json".length));

const name = (what: string) =>
  z
    .string()
    .regex(
      NAME,
      `${what} must be lowercase: a letter, then letters or digits, words joined by one _ (at most 40).`,
    )
    .refine((value) => !SQL_RESERVED.has(value), {
      error: (issue) =>
        `${what} can't be "${issue.input}", a word the database keeps for itself.`,
    });

/** Columns every entity's table has: no field may take their names. */
const COLUMNS_OF_EVERY_TABLE = ["id", "created_at", "seq"];

/** The form field that carries the access key (`useKeyedAction`): no field may take it. */
const KEY_FIELD = "key";

/** Names the generated index files take in `src/lib/generated/`: no entity may take them. */
const INDEX_NAMES = ["tables", "pages"];

/** A text field's longest value when its description gives no `max`. */
export const TEXT_MAX = 200;

const fieldName = name("A field's name")
  .refine(
    (value) => !COLUMNS_OF_EVERY_TABLE.includes(value),
    `id, created_at and seq are the columns every table has: name the field otherwise.`,
  )
  .refine(
    (value) => value !== KEY_FIELD,
    "key is the form field that carries the access key: name the field otherwise.",
  );

/** One field: its type decides what else it may say (only text has a `max`, a boolean is never required). */
const FieldSchema = z.discriminatedUnion("type", [
  z.strictObject({
    name: fieldName,
    type: z.literal("text"),
    required: z.boolean().default(false),
    max: z.number().int().min(1).max(10_000).default(TEXT_MAX),
  }),
  z.strictObject({
    name: fieldName,
    type: z.enum(["number", "email"]),
    required: z.boolean().default(false),
  }),
  z.strictObject({ name: fieldName, type: z.literal("boolean") }),
]);

const EntitySchema = z
  .strictObject({
    name: name("The name").refine(
      (value) => !INDEX_NAMES.includes(value),
      "tables and pages are the generated index files: name the entity otherwise.",
    ),
    plural: name("The plural"),
    /** Who reaches its API route: employees at /api/admin/<plural>, customers at /api/<plural>. Both need the access key. */
    access: z.enum(["employee", "customer"]),
    fields: z.array(FieldSchema).min(1).max(30),
  })
  .superRefine((entity, context) => {
    if (entity.plural === entity.name) {
      context.addIssue({
        code: "custom",
        path: ["plural"],
        message: "The plural must differ from the name.",
      });
    }
    const seen = new Set<string>();
    entity.fields.forEach((field, index) => {
      if (seen.has(field.name)) {
        context.addIssue({
          code: "custom",
          path: ["fields", index, "name"],
          message: `The field "${field.name}" is named twice.`,
        });
      }
      seen.add(field.name);
    });
  });

export type Entity = z.infer<typeof EntitySchema>;
export type Field = Entity["fields"][number];

/** A description refused: the message names its file and the reason. */
export class EntityError extends Error {}

/**
 * Reads every description (`files`, each a path under `content/entities/` and its
 * text) into entities, or throws an EntityError naming the file and the reason: the
 * text isn't JSON, the schema refuses it, its file isn't `<name>.json`, two entities
 * share a name or a plural, or its plural is a table `takenTables` already has (the
 * tables written by hand). It reads all of them or none.
 */
export function readEntities(
  files: readonly { file: string; text: string }[],
  takenTables: readonly string[],
): Entity[] {
  const owners = new Map<string, string>();
  return files.map(({ file, text }) => {
    const fail: (reason: string) => never = (reason) => {
      throw new EntityError(`${file}: ${reason}`);
    };
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      fail(`it isn't JSON: ${(error as Error).message}`);
    }
    const parsed = EntitySchema.safeParse(json);
    if (!parsed.success) fail(z.prettifyError(parsed.error));
    const entity = parsed.data;
    if (!file.endsWith(`/${entity.name}.json`)) {
      fail(`its file must be named ${entity.name}.json, after its name.`);
    }
    if (takenTables.includes(entity.plural)) {
      fail(
        `the table "${entity.plural}" already exists: choose another plural.`,
      );
    }
    for (const word of [entity.name, entity.plural]) {
      const owner = owners.get(word);
      if (owner) fail(`"${word}" is already a name or plural in ${owner}.`);
      owners.set(word, file);
    }
    return entity;
  });
}

/** A name as words for people: `work_sites` → "Work sites". */
export function labelOf(name: string): string {
  const words = name.replaceAll("_", " ");
  return words[0]!.toUpperCase() + words.slice(1);
}

/** A name as a type's name: `work_site` → "WorkSite". */
export function pascalOf(name: string): string {
  return name
    .split("_")
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join("");
}

/** Where an entity's API route is served: by who reaches it. */
export function apiPathOf(entity: Entity): string {
  return entity.access === "employee"
    ? `/api/admin/${entity.plural}`
    : `/api/${entity.plural}`;
}

/** A field as a generated page's form and table show it: plain data, safe to send to the browser. */
export type FormField = {
  name: string;
  label: string;
  type: Field["type"];
  required: boolean;
  /** A text field's longest value. */
  max?: number;
};

/** The fields as the form and table show them. */
export function formFieldsOf(entity: Entity): FormField[] {
  return entity.fields.map((field) => ({
    name: field.name,
    label: labelOf(field.name),
    type: field.type,
    required: field.type !== "boolean" && field.required,
    ...(field.type === "text" ? { max: field.max } : {}),
  }));
}
