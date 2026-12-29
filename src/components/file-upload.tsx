"use client";

import { useActionState, useRef } from "react";

import { PendingButton } from "@/components/pending-button";

/** What an upload's action answers: an error to show, or null. */
export type UploadState = { error: string | null };

const INITIAL: UploadState = { error: null };

/**
 * A button that uploads a file through a Server Action: a hidden file input and a
 * PendingButton that opens it. Choosing a file submits the form at once (requestSubmit,
 * so it goes through the form's action like any submit), and the button shows
 * `busyLabel` until the action ends; its error, if any, shows under it. Used for
 * "Attach a recording" on a request's page, "File it from a document" on the
 * new-request page and the inbox's upload.
 */
export function FileUpload({
  action,
  name,
  accept,
  label,
  busyLabel,
  inputLabel,
  multiple = false,
}: {
  action: (state: UploadState, formData: FormData) => Promise<UploadState>;
  /** The form field the file goes under. */
  name: string;
  /** The file types the picker offers, as for an input's accept attribute. */
  accept: string;
  label: string;
  busyLabel: string;
  /** The input's accessible name. */
  inputLabel: string;
  /** Whether several files can be chosen at once, all sent under `name`. */
  multiple?: boolean;
}) {
  const [state, formAction] = useActionState(action, INITIAL);
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  return (
    <form ref={form} action={formAction} className="flex flex-col gap-2">
      <input
        ref={input}
        type="file"
        name={name}
        accept={accept}
        multiple={multiple}
        hidden
        aria-label={inputLabel}
        onChange={(event) => {
          if (event.currentTarget.files?.length) form.current?.requestSubmit();
        }}
      />
      <PendingButton
        type="button"
        variant="outline"
        className="w-fit"
        busyLabel={busyLabel}
        onClick={() => input.current?.click()}
      >
        {label}
      </PendingButton>
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}
