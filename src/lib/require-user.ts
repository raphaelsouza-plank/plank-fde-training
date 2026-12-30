import "server-only";

import { headers } from "next/headers";
import { forbidden, redirect } from "next/navigation";
import { cache } from "react";

import { permits, type User, userOf } from "@/lib/auth";
import { type Role } from "@/lib/sign-in";

/**
 * Who is signed in, for pages and Server Actions (routes use `authorized`, in
 * src/lib/auth.ts). Apart from auth.ts because it needs Next.js's request, which plain
 * Node (`pnpm users`) can't load.
 */

/** The user signed in to this request, read once per render. */
export const currentUser = cache(async (): Promise<User | null> =>
  userOf(await headers()),
);

/**
 * The signed-in user, for a page or a Server Action that needs `role`: without a user
 * it goes to /sign-in, and below `role` it answers 403.
 */
export async function requireUser(role: Role): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  if (!permits(user, role)) forbidden();
  return user;
}
