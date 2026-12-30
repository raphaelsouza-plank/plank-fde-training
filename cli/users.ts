/**
 * Who may sign in, in the terminal: `pnpm users list | add "<name>" --role <role>
 * [--service] | key <user id> | revoke <key id> | connect <user id> | disconnect
 * <user id> | reseal` (src/lib/users-command.ts). `connect` reads the GitHub token from
 * standard input, so it never sits in the shell's history. It works on
 * the database DATABASE_URL names, or `.data/pg`, and is how the first admin is made. A
 * new key is printed once; only its hash is stored. It calls no paid API.
 */
import { argv, stderr, stdin, stdout } from "node:process";
import { text } from "node:stream/consumers";

import { runUsers } from "../src/lib/users-command.ts";

try {
  stdout.write(`${await runUsers(argv.slice(2), () => text(stdin))}\n`);
  process.exit(0);
} catch (error) {
  stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}
