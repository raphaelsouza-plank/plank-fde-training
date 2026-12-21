"use client";

import { useActionState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

import { submitRequest, type RequestFormState } from "./actions";

type Option = { value: string; label: string };

const INITIAL_STATE: RequestFormState = {
  errors: {},
  values: { title: "", details: "", team: "", priority: "medium" },
};

/**
 * The intake form on /requests/new. A client component only because it shows the
 * Server Action's field errors (useActionState); the options come from the server.
 */
export function RequestForm({
  teams,
  priorities,
}: {
  teams: Option[];
  priorities: Option[];
}) {
  const [state, formAction, pending] = useActionState(
    submitRequest,
    INITIAL_STATE,
  );
  const { errors, values, formError } = state;

  return (
    <form action={formAction} noValidate className="flex flex-col gap-6">
      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}

      <Field id="title" label="Title" errors={errors.title}>
        <Input
          id="title"
          name="title"
          defaultValue={values.title}
          {...invalidProps("title", errors.title)}
        />
      </Field>

      <Field id="details" label="Details" errors={errors.details}>
        <Textarea
          id="details"
          name="details"
          rows={5}
          defaultValue={values.details}
          {...invalidProps("details", errors.details)}
        />
      </Field>

      <div className="grid gap-6 sm:grid-cols-2">
        <Field id="team" label="Team" errors={errors.team}>
          <NativeSelect
            id="team"
            name="team"
            defaultValue={values.team}
            className="w-full"
            {...invalidProps("team", errors.team)}
          >
            <NativeSelectOption value="" disabled>
              Choose a team
            </NativeSelectOption>
            {teams.map(({ value, label }) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>

        <Field id="priority" label="Priority" errors={errors.priority}>
          <NativeSelect
            id="priority"
            name="priority"
            defaultValue={values.priority}
            className="w-full"
            {...invalidProps("priority", errors.priority)}
          >
            {priorities.map(({ value, label }) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      </div>

      <Button type="submit" size="lg" disabled={pending} className="self-start">
        {pending ? "Submitting…" : "Submit request"}
      </Button>
    </form>
  );
}

function Field({
  id,
  label,
  errors,
  children,
}: {
  id: string;
  label: string;
  errors: string[] | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {errors?.[0] && (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {errors[0]}
        </p>
      )}
    </div>
  );
}

/** Marks a field invalid and points it at its error message, when it has one. */
function invalidProps(id: string, errors: string[] | undefined) {
  return errors?.length
    ? { "aria-invalid": true, "aria-describedby": `${id}-error` }
    : {};
}
