"use client";

import { useId } from "react";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";
import { useFormAction } from "@/components/use-form-action";
import { type FormField } from "@/lib/entity-model";
import { type EntityFormState } from "@/lib/entities";

const INPUT_TYPE = { text: "text", email: "email", number: "number" } as const;

/**
 * A generated admin page's "Add" form: an input per field (a checkbox for a boolean),
 * sent to `action`. A refused form starts from what was typed, and its message says
 * why.
 */
export function EntityForm({
  fields,
  action,
  noun,
}: {
  fields: readonly FormField[];
  action: (
    state: EntityFormState,
    formData: FormData,
  ) => Promise<EntityFormState>;
  /** The record, in lower case ("vendor"). */
  noun: string;
}) {
  const { run, message, values } = useFormAction(action);
  const id = useId();

  return (
    <form action={run} className="mt-6 flex max-w-md flex-col gap-3">
      {fields.map((field) =>
        field.type === "boolean" ? (
          <label
            key={field.name}
            className="flex items-center gap-2 text-sm font-medium"
          >
            <input
              type="checkbox"
              name={field.name}
              defaultChecked={values?.[field.name] === "on"}
            />
            {field.label}
          </label>
        ) : (
          <div key={field.name} className="flex flex-col gap-1">
            <label
              htmlFor={`${id}-${field.name}`}
              className="text-sm font-medium"
            >
              {field.label}
              {field.required ? "" : " (optional)"}
            </label>
            <Input
              id={`${id}-${field.name}`}
              name={field.name}
              type={INPUT_TYPE[field.type]}
              step={field.type === "number" ? "any" : undefined}
              maxLength={field.max}
              required={field.required}
              defaultValue={values?.[field.name] ?? ""}
            />
          </div>
        ),
      )}
      <PendingButton className="w-fit" busyLabel="Adding…">
        Add the {noun}
      </PendingButton>
      {message}
    </form>
  );
}
