"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { track } from "@/lib/analytics";
import { NewRequestSchema } from "@/lib/request-model";
import { createRequest } from "@/lib/requests";

const FIELDS = ["title", "details", "team", "priority"] as const;

type Field = (typeof FIELDS)[number];

/** What the form shows after a failed submit: errors per field, and what was typed. */
export type RequestFormState = {
  errors: Partial<Record<Field, string[]>>;
  values: Record<Field, string>;
};

/**
 * Server Action for the intake form. Validates the submitted fields with
 * NewRequestSchema: on failure it returns the field errors (and the submitted values,
 * so the form keeps them); on success it stores the request and redirects to the list.
 */
export async function submitRequest(
  _previous: RequestFormState,
  formData: FormData,
): Promise<RequestFormState> {
  const values = Object.fromEntries(
    FIELDS.map((field) => [field, String(formData.get(field) ?? "")]),
  ) as Record<Field, string>;

  const result = NewRequestSchema.safeParse({
    ...values,
    // An unselected priority falls back to the schema's default.
    priority: values.priority || undefined,
  });

  if (!result.success) {
    return { errors: z.flattenError(result.error).fieldErrors, values };
  }

  const request = await createRequest(result.data);
  await track("request_submitted", {
    requestId: request.id,
    team: request.team,
    priority: request.priority,
  });
  // redirect() throws to end the action, so it must stay outside any try/catch.
  redirect("/requests");
}
