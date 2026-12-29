import { listUsers } from "@/lib/auth";
import { listConnected } from "@/lib/credentials";
import { pageMetadata } from "@/lib/metadata";
import { requireUser } from "@/lib/require-user";

import {
  AddKeyButton,
  AddUserForm,
  RevokeButton,
  RevokeGithubButton,
} from "./user-forms";

export const metadata = pageMetadata({
  title: "Users",
  description:
    "Who may sign in: people and services, their roles and keys, for admins.",
  path: "/admin/users",
});

const when = (date: Date) => date.toISOString().slice(0, 16).replace("T", " ");

/**
 * Who may sign in, admins only: add a person or a service with a role, issue a key
 * beside the ones they hold, and revoke a key, which ends its sessions at once. A key
 * shows once, when it is issued; the list shows only when each was made or revoked,
 * and since when a person has had a GitHub token connected, which an admin can revoke.
 */
export default async function UsersPage() {
  await requireUser("admin");
  const [users, tokens] = await Promise.all([
    listUsers(),
    listConnected("github"),
  ]);
  const tokenOf = new Map(tokens.map((token) => [token.user_id, token]));

  return (
    <main>
      <h1 className="text-2xl font-semibold tracking-tight">Users</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        People and services who may sign in, each with one role: viewer,
        employee, agent or admin, each able to do what the ones before it can.
        The same list is in the terminal with <code>pnpm users</code>.
      </p>
      <AddUserForm />
      <ul className="mt-10 divide-y divide-border rounded-lg border border-border">
        {users.map((user) => (
          <li key={user.id} className="flex flex-col gap-3 p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p>
                <span className="font-medium">{user.name}</span>{" "}
                <span className="text-sm text-muted-foreground">
                  {user.role} · {user.kind}
                </span>
              </p>
              <AddKeyButton user={user.id} />
            </div>
            <ul className="flex flex-col gap-2 text-sm">
              {user.keys.map((key) => (
                <li key={key.id} className="flex flex-wrap items-center gap-3">
                  <span className="text-muted-foreground">
                    Key made {when(key.created_at)}
                    {key.revoked_at ? `, revoked ${when(key.revoked_at)}` : ""}
                  </span>
                  {key.revoked_at ? null : <RevokeButton keyId={key.id} />}
                </li>
              ))}
              {tokenOf.has(user.id) ? (
                <li className="flex flex-wrap items-center gap-3">
                  <span className="text-muted-foreground">
                    GitHub token connected{" "}
                    {when(tokenOf.get(user.id)!.created_at)}
                  </span>
                  <RevokeGithubButton user={user.id} />
                </li>
              ) : null}
            </ul>
          </li>
        ))}
      </ul>
    </main>
  );
}
