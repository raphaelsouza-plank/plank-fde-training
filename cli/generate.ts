/**
 * `pnpm generate [--check]`: writes the files of every entity described in
 * `content/entities/*.json` and removes the generated files no description gives any
 * more (`src/lib/generate.ts`). With --check it writes nothing and fails, naming each
 * file, when a generated file differs from its description, is missing or is left
 * over: `pnpm check` runs it first. A refused description stops it before anything is
 * written.
 */
import { argv, cwd, exit, stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

import { DESCRIPTIONS, generateFiles } from "../src/lib/entity-files.ts";

function fail(message: string): never {
  stderr.write(`pnpm generate: ${message}\n`);
  exit(1);
}

try {
  const { check } = parseArgs({
    args: argv.slice(2),
    options: { check: { type: "boolean", default: false } },
  }).values;
  const result = await generateFiles(cwd(), check);
  if (result.problems.length) {
    fail(
      `${result.problems.join("; ")}. Generated files are never edited by hand: change the description in ${DESCRIPTIONS}/ and run pnpm generate.`,
    );
  }
  stdout.write(
    check
      ? `${result.unchanged} generated files are up to date.\n`
      : `${result.written.length} written, ${result.removed.length} removed, ${result.unchanged} unchanged.\n`,
  );
} catch (error) {
  fail((error as Error).message);
}
