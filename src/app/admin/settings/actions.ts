"use server";

import { requireUser } from "@/lib/require-user";
import { refresh } from "next/cache";
import { z } from "zod";

import { forgetAll, forgetById } from "@/lib/memory";
import { withTrace } from "@/lib/tracing";
import { visitorId } from "@/lib/visitor";

/** Admin actions are traced as admin; none of them calls a model today. */
const TRACE = { caller: "admin", name: "settings", prompt: "none" };

// Bound arguments come back from the browser, so they are untrusted input.
const MemoryIdSchema = z.uuid();

/**
 * Server Function behind each memory's Forget button, bound to its id. Forgets it for
 * this browser's visitor only, so an id from someone else's list deletes nothing. A
 * request without a visitor id, or an id that isn't a UUID, changes nothing.
 */
export async function forgetMemory(id: string): Promise<void> {
  await requireUser("admin");
  return withTrace(TRACE, () => forgetOne(id));
}

async function forgetOne(id: string): Promise<void> {
  const memoryId = MemoryIdSchema.safeParse(id);
  if (!memoryId.success) return;
  const visitor = await visitorId();
  if (!visitor) return;

  await forgetById(visitor, memoryId.data);
  refresh();
}

/** Server Function behind Forget all: forgets every memory of this browser's visitor. */
export async function forgetAllMemories(): Promise<void> {
  await requireUser("admin");
  return withTrace(TRACE, () => forgetEverything());
}

async function forgetEverything(): Promise<void> {
  const visitor = await visitorId();
  if (!visitor) return;

  await forgetAll(visitor);
  refresh();
}
