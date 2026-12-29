import { parseArgs } from "node:util";

import { z } from "zod";

import {
  createUser,
  issueKey,
  listUsers,
  NewUserSchema,
  revokeKey,
} from "./auth.ts";
import { ROLES } from "./sign-in.ts";

/**
 * `pnpm users`, apart from the terminal (cli/users.ts): who may sign in, in the database
 * the app uses. It is how the first admin is made, since /admin/users needs one.
 * Returns what to print; a bad command throws with its usage.
 */
export const USERS_USAGE = `Usage:
  pnpm users list
  pnpm users add "<name>" --role ${ROLES.join("|")} [--service]
  pnpm users key <user id>
  pnpm users revoke <key id>`;

export async function runUsers(args: readonly string[]): Promise<string> {
  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    options: {
      role: { type: "string" },
      service: { type: "boolean", default: false },
    },
  });
  const [command, target, ...rest] = positionals;
  const usage = (problem: string) => new Error(`${problem}\n\n${USERS_USAGE}`);
  const extra = command === "list" ? [target, ...rest] : rest;
  if (extra.some((arg) => arg !== undefined)) {
    throw usage(`Unexpected: ${extra.join(" ")}`);
  }

  switch (command) {
    case "list": {
      const users = await listUsers();
      if (users.length === 0) {
        return 'No users yet. Make the first admin with pnpm users add "<name>" --role admin.';
      }
      return users
        .map((user) =>
          [
            `${user.name} (${user.role}, ${user.kind}) ${user.id}`,
            ...user.keys.map(
              (key) =>
                `  key ${key.id} made ${key.created_at.toISOString()}${
                  key.revoked_at
                    ? `, revoked ${key.revoked_at.toISOString()}`
                    : ""
                }`,
            ),
          ].join("\n"),
        )
        .join("\n");
    }
    case "add": {
      const input = NewUserSchema.safeParse({
        name: target,
        kind: values.service ? "service" : "person",
        role: values.role,
      });
      if (!input.success) {
        throw usage(
          input.error.issues
            .map(({ path, message }) => `${path.join(".")}: ${message}`)
            .join("\n"),
        );
      }
      const user = await createUser(input.data);
      const { id, key } = await issueKey(user.id);
      return `Added ${user.name} (${user.role}, ${user.kind}) ${user.id}\n${shown(id, key)}`;
    }
    case "key": {
      const userId = z.uuid().safeParse(target);
      if (!userId.success)
        throw usage("key needs a user id (pnpm users list).");
      // The key's user must exist (a foreign key), so an unknown id stores nothing.
      const issued = await issueKey(userId.data).catch(() => null);
      if (!issued) throw usage(`No user has the id ${userId.data}.`);
      return shown(issued.id, issued.key);
    }
    case "revoke": {
      const keyId = z.uuid().safeParse(target);
      if (!keyId.success)
        throw usage("revoke needs a key id (pnpm users list).");
      return (await revokeKey(keyId.data))
        ? `Revoked key ${keyId.data}: its sessions end now.`
        : `No live key has the id ${keyId.data}.`;
    }
    default:
      throw usage(command ? `Unknown command: ${command}` : "Name a command.");
  }
}

/** A new key, printed once: only its hash is kept, so it can't be shown again. */
function shown(id: string, key: string): string {
  return `Key ${id} (shown once, only its hash is kept): ${key}`;
}
