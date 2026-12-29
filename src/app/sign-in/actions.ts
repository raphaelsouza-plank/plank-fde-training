"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";

import { endSession, startSession } from "@/lib/auth";
import { type FormActionState } from "@/components/use-form-action";
import { safeNext, SESSION_COOKIE } from "@/lib/sign-in";

const KeySchema = z.string().trim().min(1, "Enter your key.").max(200);

/**
 * Trades a key for a 7-day session in an httpOnly cookie, then goes to `next` when it
 * is a page on this site (`safeNext`), else home. A key that is unknown or revoked gets
 * one message, the same for both.
 */
export async function signIn(
  _state: FormActionState,
  formData: FormData,
): Promise<FormActionState> {
  const key = KeySchema.safeParse(formData.get("key"));
  if (!key.success) return { error: key.error.issues[0]!.message };
  const session = await startSession(key.data);
  if (!session) return { error: "That key doesn't open a session." };

  (await cookies()).set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: "lax",
    // Secure over https only, as the visitor cookie (src/proxy.ts), so http://localhost works.
    secure: (await headers()).get("x-forwarded-proto") === "https",
    path: "/",
    expires: session.expiresAt,
  });
  redirect(safeNext(formData.get("next")));
}

/** Ends this browser's session and forgets its cookie. */
export async function signOut(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await endSession(token);
  jar.delete(SESSION_COOKIE);
  redirect("/sign-in");
}
