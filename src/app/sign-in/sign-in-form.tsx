"use client";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFormAction } from "@/components/use-form-action";

import { signIn } from "./actions";

/** The key box: it posts the key and the page to return to, and shows a refusal. */
export function SignInForm({ next }: { next: string }) {
  const { run, message } = useFormAction(signIn);
  return (
    <form action={run} className="mt-6 grid gap-3">
      <input type="hidden" name="next" value={next} />
      <Label htmlFor="key">Key</Label>
      <Input
        id="key"
        name="key"
        type="password"
        autoComplete="current-password"
        required
        placeholder="wbk_…"
      />
      {message}
      <PendingButton busyLabel="Signing in…" className="justify-self-start">
        Sign in
      </PendingButton>
    </form>
  );
}
