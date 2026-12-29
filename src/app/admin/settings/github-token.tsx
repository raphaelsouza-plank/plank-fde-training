"use client";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";
import { useFormAction } from "@/components/use-form-action";

import { connectGithub } from "./actions";

/**
 * Takes the signed-in person's own GitHub token. The field is a password field and is
 * never filled back in: once connected, the page shows only that one is there.
 */
export function GithubTokenForm({ connected }: { connected: boolean }) {
  const { run, message } = useFormAction(connectGithub);
  return (
    <form action={run} className="mt-4 flex max-w-md flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        {connected ? "Replace it with another token" : "GitHub token"}
        <Input
          name="token"
          type="password"
          autoComplete="off"
          required
          minLength={20}
          maxLength={255}
        />
      </label>
      <PendingButton className="w-fit" busyLabel="Connecting…">
        Connect
      </PendingButton>
      {message}
    </form>
  );
}
