"use server";

import { requireUser } from "@/lib/require-user";
import { refresh } from "next/cache";
import { z } from "zod";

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
  return withTrace(TRACE, () => forgetOne(memoryOwner(user, undefined)!, id));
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
    await forgetAll(memoryOwner(user, undefined)!);
    refresh();
  });
}
