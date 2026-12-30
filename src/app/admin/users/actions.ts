"use server";

import { refresh } from "next/cache";
import { z } from "zod";

import { type FormActionState } from "@/components/use-form-action";
import { createUser, issueKey, NewUserSchema, revokeKey } from "@/lib/auth";
import { revokeCredential } from "@/lib/credentials";
import { requireUser } from "@/lib/require-user";

/**
 * The Server Actions behind /admin/users, admins only: each checks the role before it
 * reads the form. A new key is in the answer once; only its hash is kept.
 */

const shown = (key: string) => `Key (shown once, copy it now): ${key}`;

export async function addUser(
  _state: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireUser("admin");
  const input = NewUserSchema.safeParse({
    name: formData.get("name"),
    kind: formData.get("kind"),
    role: formData.get("role"),
  });
  if (!input.success) {
    return {
      error: input.error.issues.map(({ message }) => message).join(" "),
      values: Object.fromEntries(
        ["name", "kind", "role"].map((name) => [
          name,
          String(formData.get(name) ?? ""),
        ]),
      ),
    };
  }
  const user = await createUser(input.data);
  const { key } = await issueKey(user.id);
  refresh();
  return { error: null, saved: `Added ${user.name}. ${shown(key)}` };
}

export async function addKey(
  _state: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireUser("admin");
  const userId = z.uuid().safeParse(formData.get("user"));
  if (!userId.success) return { error: "No such user." };
  const { key } = await issueKey(userId.data).catch(() => ({ key: null }));
  if (!key) return { error: "No such user." };
  refresh();
  return { error: null, saved: shown(key) };
}

export async function revoke(
  _state: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireUser("admin");
  const keyId = z.uuid().safeParse(formData.get("key"));
  if (!keyId.success || !(await revokeKey(keyId.data))) {
    return { error: "No live key has that id." };
  }
  refresh();
  return { error: null, saved: "Revoked: its sessions have ended." };
}

/** Revokes a person's GitHub token: it is never used again. */
export async function revokeGithub(
  _state: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  await requireUser("admin");
  const userId = z.uuid().safeParse(formData.get("user"));
  if (!userId.success || !(await revokeCredential(userId.data, "github"))) {
    return { error: "That person has no GitHub token connected." };
  }
  refresh();
  return { error: null, saved: "Revoked their GitHub token." };
}
