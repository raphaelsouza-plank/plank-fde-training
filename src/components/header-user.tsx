import Link from "next/link";

import { signOut } from "@/app/sign-in/actions";
import { buttonVariants } from "@/components/ui/button";
import { type User } from "@/lib/auth";
import { currentUser } from "@/lib/require-user";

/** The header's corner: who is signed in, with a sign-out button, or a sign-in link. */
export async function HeaderUser() {
  return <HeaderUserView user={await currentUser()} />;
}

/** What `HeaderUser` shows for `user`, apart from reading it, so it can be tested. */
export function HeaderUserView({ user }: { user: User | null }) {
  if (!user) {
    return (
      <Link href="/sign-in" className={buttonVariants({ variant: "outline" })}>
        Sign in
      </Link>
    );
  }
  return (
    <form action={signOut} className="flex items-center gap-2 text-sm">
      <span>
        <span className="font-medium">{user.name}</span>{" "}
        <span className="text-muted-foreground">({user.role})</span>
      </span>
      <button type="submit" className={buttonVariants({ variant: "ghost" })}>
        Sign out
      </button>
    </form>
  );
}
