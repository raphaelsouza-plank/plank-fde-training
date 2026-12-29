// Relative `.ts` imports, not `@/`: `pnpm generate` loads this module in plain Node.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { format, resolveConfig } from "prettier";

import { filesOf, generate, isGenerated } from "./entity-generator.ts";
import {
  EntityError,
  isDescriptionFile,
  readEntities,
} from "./entity-model.ts";

/** Where the descriptions are. */
export const DESCRIPTIONS = "content/entities";

/** The folders generated files go in, searched for ones left over. */
/** Where the generated modules and index files go. */
const GENERATED_TABLES_DIR = "src/lib/generated";

const SCANNED = [GENERATED_TABLES_DIR, "src/app/api", "src/app/admin"];

/** What `pnpm generate` did, or with `check`, what it found wrong. */
type GenerateResult = {
  written: string[];
  removed: string[];
  unchanged: number;
  /** With `check`: each generated file that differs, is missing or is left over. */
  problems: string[];
};

/**
 * `pnpm generate` in the repository at `root`: the files of every description in
 * `content/entities/*.json` (`entity-generator.ts`), run through the repo's Prettier,
 * written where they changed, and the generated files no description gives any more
 * removed, with their folders once empty. With `check` it writes nothing and lists each
 * generated file that differs from what the descriptions give, is missing or is left
 * over. It throws, before writing anything, when a description is refused
 * (`readEntities`) or a file it would write wasn't generated.
 */
export async function generateFiles(
  root: string,
  check: boolean,
): Promise<GenerateResult> {
  const at = (file: string) => path.join(root, file);
  const textOf = (file: string) =>
    existsSync(at(file)) ? readFileSync(at(file), "utf8") : null;
  const filesUnder = (dir: string) =>
    existsSync(at(dir))
      ? readdirSync(at(dir), { withFileTypes: true, recursive: true })
          .filter((entry) => entry.isFile())
          .map((entry) =>
            path.relative(root, path.join(entry.parentPath, entry.name)),
          )
      : [];

  // Every file there is a description: a mistyped one is refused, not passed over (which
  // would remove its entity's files). Hidden files, such as .DS_Store, are left out.
  const inDescriptions = filesUnder(DESCRIPTIONS).filter(
    (file) => !path.basename(file).startsWith("."),
  );
  const stray = inDescriptions.find(
    (file) => !isDescriptionFile(path.basename(file)),
  );
  if (stray) {
    throw new EntityError(
      `${stray}: only descriptions go in ${DESCRIPTIONS}/, each named <name>.json in lowercase.`,
    );
  }
  const descriptions = inDescriptions
    .sort()
    .map((file) => ({ file, text: textOf(file)! }));
  // The tables written by hand, which no plural may take: every table a source file
  // creates, wherever it is (`BASE_SCHEMA`, and `chunks` in knowledge.ts), but the
  // generated ones.
  const tablesByHand = [
    ...new Set(
      filesUnder("src")
        .filter(
          (file) =>
            /\.tsx?$/.test(file) &&
            !file.startsWith(`${GENERATED_TABLES_DIR}/`),
        )
        .flatMap((file) =>
          [...textOf(file)!.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(
            (match) => match[1]!,
          ),
        ),
    ),
  ];
  const entities = readEntities(descriptions, tablesByHand);

  const expected = new Map<string, string>();
  for (const [file, text] of generate(entities)) {
    const options = (await resolveConfig(at(file))) ?? {};
    expected.set(file, await format(text, { ...options, filepath: at(file) }));
  }

  const handWritten = [...expected.keys()].filter((file) => {
    const text = textOf(file);
    return text !== null && !isGenerated(text);
  });
  if (handWritten.length) {
    // The entity whose files they are; an index file belongs to every description.
    const owner = entities.find((entity) =>
      filesOf(entity).some(([file]) => file === handWritten[0]),
    );
    const source = owner ? `${DESCRIPTIONS}/${owner.name}.json` : DESCRIPTIONS;
    throw new EntityError(
      `${source}: it would write over ${handWritten.join(", ")}, which pnpm generate didn't write: choose another name or plural.`,
    );
  }

  const changed = [...expected].filter(([file, text]) => textOf(file) !== text);
  const leftOver = SCANNED.flatMap(filesUnder).filter(
    (file) => !expected.has(file) && isGenerated(textOf(file)!),
  );
  const unchanged = expected.size - changed.length;

  if (check) {
    const problems = [
      ...changed.map(([file]) =>
        textOf(file) === null
          ? `${file} is missing`
          : `${file} differs from what its description gives`,
      ),
      ...leftOver.map((file) => `${file} has no description any more`),
    ];
    return { written: [], removed: [], unchanged, problems };
  }

  for (const [file, text] of changed) {
    mkdirSync(path.dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  }
  for (const file of leftOver) {
    rmSync(at(file));
    for (
      let dir = path.dirname(file);
      !SCANNED.includes(dir) && readdirSync(at(dir)).length === 0;
      dir = path.dirname(dir)
    ) {
      rmdirSync(at(dir));
    }
  }
  return {
    written: changed.map(([file]) => file),
    removed: leftOver,
    unchanged,
    problems: [],
  };
}
