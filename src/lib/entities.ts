import "server-only";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { connection } from "next/server";
import { type z } from "zod";

import { invalid, NO_STORE, readJson, refuseCall } from "@/lib/api-lock";
import {
  checkChatAccess,
  clientIp,
  peekChatRequest,
  takeChatRequest,
} from "@/lib/chat-access";
import { type FormField } from "@/lib/entity-model";

/**
 * What the code `pnpm generate` writes calls at run time: a generated API route is
 * `entityRoute`, and a generated admin page's Server Action is `addRecord`, both behind
 * the chat's access key. Nothing here knows an entity: each
 * generated module passes its own schema and fields.
 */

/** What a generated page's form shows after a submit. */
export type EntityFormState = {
  error: string | null;
  /** The access key is missing or wrong: the form asks for it. */
  needsKey?: boolean;
  saved?: string;
  /** A refused form's fields as they were sent, the key left out, so the form starts from them again. */
  values?: Record<string, string>;
};

/**
 * A form's values as the entity's schema reads them: a text or email field trimmed,
 * and left out when empty, a number field as a number (`NaN` when it isn't one, so the
 * schema refuses it), a checkbox as true when ticked and false otherwise. Nothing is
 * read that isn't one of `fields`.
 */
export function readForm(
  formData: FormData,
  fields: readonly FormField[],
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = formData.get(field.name);
    if (field.type === "boolean") {
      values[field.name] = raw === "on";
      continue;
    }
    const text = typeof raw === "string" ? raw.trim() : "";
    if (text === "") continue;
    values[field.name] = field.type === "number" ? Number(text) : text;
  }
  return values;
}

/**
 * The Server Action behind a generated page's "Add" form: with the chat's access key
 * (sent by the form under `key`; a wrong one costs a turn of the hour's budget), reads
 * the form into `schema` and stores what it gives with `create`, then refreshes the page.
 * Invalid input is refused with every message and nothing is stored; a refused form
 * gets its values back. `page` names the page in the log, `noun` the record in the
 * answer ("Added the vendor.").
 */
export async function addRecord<T>(
  formData: FormData,
  {
    page,
    noun,
    fields,
    schema,
    create,
  }: {
    page: string;
    noun: string;
    fields: readonly FormField[];
    schema: z.ZodType<T>;
    create: (input: T) => Promise<unknown>;
  },
): Promise<EntityFormState> {
  const values = Object.fromEntries(
    fields.flatMap(({ name }) => {
      const value = formData.get(name);
      return typeof value === "string" ? [[name, value]] : [];
    }),
  );
  const refused = (state: Omit<EntityFormState, "values">) => ({
    ...state,
    values,
  });

  const key = formData.get("key");
  const access = checkChatAccess(
    typeof key === "string" && key ? `Bearer ${key}` : null,
  );
  if (access === "unconfigured") {
    console.error(
      `${page}: CHAT_API_SECRET is not set; refusing outside development.`,
    );
    return refused({ error: `Adding a ${noun} isn't available here.` });
  }
  // The hour's budget comes first, as on the API route: once it is used up, no key is
  // tried, right or wrong, so the key can't be guessed through the form. A wrong key
  // takes a turn; when the budget can't be checked, nothing is added.
  const ip = clientIp(await headers());
  const tooMany = refused({
    error: "Too many tries this hour; try again later.",
  });
  try {
    if (!(await peekChatRequest(ip)).allowed) return tooMany;
    if (access === "unauthorized") {
      if (!(await takeChatRequest(ip)).allowed) return tooMany;
      return refused({
        error: `Enter the chat's access key below, then add the ${noun} again.`,
        needsKey: true,
      });
    }
  } catch (error) {
    console.error(`${page}: the request limit can't be checked: ${error}`);
    return refused({ error: `Adding a ${noun} isn't available right now.` });
  }

  const input = schema.safeParse(readForm(formData, fields));
  if (!input.success) {
    const messages = [...new Set(input.error.issues.map((i) => i.message))];
    return refused({ error: messages.join(" ") });
  }
  try {
    await create(input.data);
  } catch (error) {
    console.error(`${page}: adding a ${noun} failed: ${error}`);
    return refused({
      error: `Something went wrong adding the ${noun}. Try again.`,
    });
  }
  refresh();
  return { error: null, saved: `Added the ${noun}.` };
}

/** The largest POST body a generated route reads, in bytes; a bigger one is refused before it is buffered. */
export const MAX_BODY_BYTES = 16_000;

/**
 * A generated API route's handlers, both behind the chat's access key (`refuseCall`:
 * 401 without it, 429 once wrong keys used up the hour's budget). GET answers 200 with
 * `{ [many]: [...] }`, the records `list` gives. POST reads a JSON body (400 when it is
 * over MAX_BODY_BYTES or not JSON), checks it with `schema` (400 with the issues,
 * nothing stored) and answers 201 with `{ [one]: record }`, the record `create` stored.
 * Dates go out as ISO 8601 strings. `path` names the route in the log, `nouns` in a 503.
 */
export function entityRoute<T, R extends { createdAt: Date }>({
  path,
  nouns,
  one,
  many,
  schema,
  create,
  list,
}: {
  path: string;
  nouns: string;
  one: string;
  many: string;
  schema: z.ZodType<T>;
  create: (input: T) => Promise<R>;
  list: () => Promise<R[]>;
}) {
  const lock = (request: Request) =>
    refuseCall(request, path, `The ${nouns} API`);
  const toJson = (record: R) => ({
    ...record,
    createdAt: record.createdAt.toISOString(),
  });
  return {
    async GET(request: Request) {
      await connection();
      const refused = await lock(request);
      if (refused) return refused;
      return Response.json(
        { [many]: (await list()).map(toJson) },
        { headers: NO_STORE },
      );
    },
    async POST(request: Request) {
      const refused = await lock(request);
      if (refused) return refused;
      const read = await readJson(request, MAX_BODY_BYTES);
      if (read instanceof Response) return read;
      const input = schema.safeParse(read.body);
      if (!input.success) return invalid(input.error.issues);
      return Response.json(
        { [one]: toJson(await create(input.data)) },
        { status: 201, headers: NO_STORE },
      );
    },
  };
}
