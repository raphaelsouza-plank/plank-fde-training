"use client";

import { Loader2 } from "lucide-react";
import { type ComponentProps, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";

/**
 * A button for a form whose action takes a while: while the form's action runs it is
 * disabled and busy, with a spinner and `busyLabel` in place of its children. It submits
 * its form unless given another `type`: Base UI's button is `type="button"` by default,
 * so without this a click would do nothing. Used by a request's recording upload and
 * its question box, the inbox's review and reminders buttons, and Sync now.
 */
export function PendingButton({
  busyLabel,
  children,
  disabled,
  ...props
}: ComponentProps<typeof Button> & { busyLabel: ReactNode }) {
  const { pending } = useFormStatus();

  return (
    <Button
      type="submit"
      {...props}
      disabled={pending || disabled}
      aria-busy={pending}
    >
      {pending ? (
        <>
          <Loader2 aria-hidden className="motion-safe:animate-spin" />
          {busyLabel}
        </>
      ) : (
        children
      )}
    </Button>
  );
}
