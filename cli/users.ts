/**
 * Who may sign in, in the terminal: `pnpm users list | add "<name>" --role <role>
 * [--service] | key <user id> | revoke <key id>` (src/lib/users-command.ts). It works on
 * the database DATABASE_URL names, or `.data/pg`, and is how the first admin is made. A
 * new key is printed once; only its hash is stored. It calls no paid API.
 */
import { argv, stderr, stdout } from "node:process";

import { runUsers } from "../src/lib/users-command.ts";

try {
  stdout.write(`${await runUsers(argv.slice(2))}\n`);
  process.exit(0);
} catch (error) {
  stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
}
