"use client";

import { PendingButton } from "@/components/pending-button";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { useFormAction } from "@/components/use-form-action";
import { ROLES } from "@/lib/sign-in";

import { addKey, addUser, revoke, revokeGithub } from "./actions";

/** Adds a person or a service with a role, and shows its first key once. */
export function AddUserForm() {
  const { run, message, values } = useFormAction(addUser);
  return (
    <form action={run} className="mt-6 flex max-w-md flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Name
        <Input
          name="name"
          required
          maxLength={100}
          defaultValue={values?.name ?? ""}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Kind
        <NativeSelect name="kind" defaultValue={values?.kind ?? "person"}>
          <NativeSelectOption value="person">Person</NativeSelectOption>
          <NativeSelectOption value="service">Service</NativeSelectOption>
        </NativeSelect>
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Role
        <NativeSelect name="role" defaultValue={values?.role ?? "viewer"}>
          {ROLES.map((role) => (
            <NativeSelectOption key={role} value={role}>
              {role}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <PendingButton className="w-fit" busyLabel="Adding…">
        Add and issue a key
      </PendingButton>
      {message}
    </form>
  );
}

/** Issues a user another key, beside the ones they hold. */
export function AddKeyButton({ user }: { user: string }) {
  const { run, message } = useFormAction(addKey);
  return (
    <form action={run} className="flex flex-col gap-1">
      <input type="hidden" name="user" value={user} />
      <PendingButton
        variant="outline"
        size="sm"
        className="w-fit"
        busyLabel="Issuing…"
      >
        Issue a key
      </PendingButton>
      {message}
    </form>
  );
}

/** Revokes a key, which ends the sessions it started. */
export function RevokeButton({ keyId }: { keyId: string }) {
  const { run, message } = useFormAction(revoke);
  return (
    <form action={run} className="inline-flex flex-col gap-1">
      <input type="hidden" name="key" value={keyId} />
      <PendingButton variant="outline" size="sm" busyLabel="Revoking…">
        Revoke
      </PendingButton>
      {message}
    </form>
  );
}

/** Revokes a person's connected GitHub token. */
export function RevokeGithubButton({ user }: { user: string }) {
  const { run, message } = useFormAction(revokeGithub);
  return (
    <form action={run} className="inline-flex flex-col gap-1">
      <input type="hidden" name="user" value={user} />
      <PendingButton variant="outline" size="sm" busyLabel="Revoking…">
        Revoke token
      </PendingButton>
      {message}
    </form>
  );
}
