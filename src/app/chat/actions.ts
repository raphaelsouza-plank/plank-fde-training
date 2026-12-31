"use server";

import { ChatIdSchema } from "@/app/api/chat/types";
import { type LinkResult } from "@/components/link-code";
import { linkCode } from "@/lib/channels";
import { memoryOwner } from "@/lib/memory";
import { currentUser } from "@/lib/require-user";
import { visitorId } from "@/lib/visitor";

/**
 * Server Function behind "Continue on your phone": a code that links the phone it is
 * sent from to this conversation, for the person read on the server (the signed-in
 * user, else the browser's visitor cookie), never from the browser. A caller with no
 * person, or an id that isn't a chat id, gets an error and no code.
 */
export async function continueOnPhone(chatId: string): Promise<LinkResult> {
  const id = ChatIdSchema.safeParse(chatId);
  if (!id.success)
    return { error: "This chat has no id a phone can continue." };
  const [user, visitor] = await Promise.all([currentUser(), visitorId()]);
  const person = memoryOwner(user, visitor);
  if (!person) {
    return {
      error: "Open this page in a browser that keeps cookies to get a code.",
    };
  }
  const { code, expiresAt } = await linkCode(person, id.data);
  return { code, expiresAt: expiresAt.toISOString() };
}
