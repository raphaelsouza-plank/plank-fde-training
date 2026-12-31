"use server";

import { requireUser } from "@/lib/require-user";
import { refresh } from "next/cache";
import { z } from "zod";

import { type FormActionState } from "@/components/use-form-action";
import { config } from "@/lib/config";
import {
  revokeCredential,
  saveCredential,
  TokenSchema,
} from "@/lib/credentials";
import { type LinkResult } from "@/components/link-code";
import { linkCode } from "@/lib/channels";
import { latestConversation } from "@/lib/history";
import { forgetAll, forgetById, memoryOwner } from "@/lib/memory";
import { withTrace } from "@/lib/tracing";

/** Admin actions are traced as admin; none of them calls a model today. */
const TRACE = { caller: "admin", name: "settings", prompt: "none" };

// Bound arguments come back from the browser, so they are untrusted input.
const MemoryIdSchema = z.uuid();

/**
 * Server Function behind each memory's Forget button, bound to its id. Forgets it for
 * the signed-in admin only, so an id from someone else's list deletes nothing. An id
 * that isn't a UUID changes nothing.
 */
export async function forgetMemory(id: string): Promise<void> {
  const user = await requireUser("admin");
  return withTrace(TRACE, () => forgetOne(memoryOwner(user), id));
}

async function forgetOne(owner: string, id: string): Promise<void> {
  const memoryId = MemoryIdSchema.safeParse(id);
  if (!memoryId.success) return;
  await forgetById(owner, memoryId.data);
  refresh();
}

/** Server Function behind Forget all: forgets every memory of the signed-in admin. */
export async function forgetAllMemories(): Promise<void> {
  const user = await requireUser("admin");
  return withTrace(TRACE, async () => {
    await forgetAll(memoryOwner(user));
    refresh();
  });
}

/**
 * Server Function behind Connect on the GitHub token form: seals the signed-in person's
 * own token, replacing the one they had. The token is never sent back, not even when
 * the form is refused.
 */
export async function connectGithub(
  _state: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  const user = await requireUser("viewer");
  const token = TokenSchema.safeParse(formData.get("token"));
  if (!token.success) return { error: token.error.issues[0]!.message };
  if (!config.secretsKey) {
    return {
      error: "This deployment has no SECRETS_KEY, so it can't keep a token.",
    };
  }
  await saveCredential(user.id, "github", token.data);
  refresh();
  return { error: null, saved: "Connected: only its sealed form is kept." };
}

/** Server Function behind Disconnect: revokes the signed-in person's own token. */
export async function disconnectGithub(): Promise<void> {
  const user = await requireUser("viewer");
  await revokeCredential(user.id, "github");
  refresh();
}

/**
 * Server Function behind "Link Slack": a code that links the Slack account it is sent
 * from to the signed-in employee and their latest conversation (a new one when they
 * have none), so Slack continues it with the tools of their role.
 */
export async function linkSlack(): Promise<LinkResult> {
  const user = await requireUser("employee");
  const person = memoryOwner(user);
  const conversation =
    (await latestConversation(person)) ?? crypto.randomUUID();
  const { code, expiresAt } = await linkCode(person, conversation);
  return { code, expiresAt: expiresAt.toISOString() };
}
