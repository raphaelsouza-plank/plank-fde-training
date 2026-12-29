import "server-only";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { type z } from "zod";

import { checkChatAccess, clientIp, takeChatRequest } from "@/lib/chat-access";
import { type FormField } from "@/lib/entity-model";

/**
 * What the code `pnpm generate` writes calls at run time: the form of a generated
 * admin page reads its fields here, and its Server Action adds the record through
 * `addRecord`, behind the chat's access key. Nothing here knows an entity: each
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
  if (access === "unauthorized") {
    try {
      const quota = await takeChatRequest(clientIp(await headers()));
      if (!quota.allowed) {
        return refused({ error: "Too many tries this hour; try again later." });
      }
    } catch (error) {
      console.error(`${page}: the request limit can't be checked: ${error}`);
    }
    return refused({
      error: `Enter the chat's access key below, then add the ${noun} again.`,
      needsKey: true,
    });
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
