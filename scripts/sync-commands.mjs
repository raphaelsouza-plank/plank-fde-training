// Writes OpenCode's commands from the skills: .opencode/commands/<skill>.md for each
// .claude/skills/<skill>/SKILL.md. Run `pnpm sync:commands` whenever a skill changes;
// scripts/agent-config.test.ts fails while a command differs from its skill.
//
// Each command is a copy, not a link, so that it carries only the front matter OpenCode
// documents (`description`), not the skill's own keys (`name`, `argument-hint`,
// `allowed-tools`). The body, with its $ARGUMENTS, is the skill's.

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse, stringify } from "yaml";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SKILLS_DIR = path.join(ROOT, ".claude", "skills");
export const COMMANDS_DIR = path.join(ROOT, ".opencode", "commands");

/** A skill's OpenCode command: its description as the front matter, then its body. */
export function commandOf(name, skill) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(skill);
  if (!match) throw new Error(`${name}: SKILL.md has no front matter`);
  const [, frontMatter, body] = match;
  const fields = parse(frontMatter);
  if (typeof fields !== "object" || fields === null) {
    throw new Error(`${name}: SKILL.md's front matter must be a mapping`);
  }
  const { name: declared, description } = fields;
  if (declared !== name) {
    throw new Error(`${name}: the skill's name must be its folder's, ${name}`);
  }
  if (typeof description !== "string" || !description) {
    throw new Error(`${name}: SKILL.md has no description`);
  }
  return `---\n${stringify({ description }, { lineWidth: 0 })}---\n${body}`;
}

/** Every skill's command, by skill name, in name order. */
export function commands() {
  return new Map(
    readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .map((name) => [
        name,
        commandOf(
          name,
          readFileSync(path.join(SKILLS_DIR, name, "SKILL.md"), "utf8"),
        ),
      ]),
  );
}

/**
 * Writes each command to `dir` as `<name>.md`, then removes the `.md` files whose name
 * isn't in `written`, so a removed skill's command goes too. The writes come first, so a
 * run that fails midway never leaves the folder empty; files that aren't `.md` stay.
 */
export function sync(dir, written) {
  mkdirSync(dir, { recursive: true });
  for (const [name, command] of written) {
    writeFileSync(path.join(dir, `${name}.md`), command);
  }
  for (const file of readdirSync(dir)) {
    if (file.endsWith(".md") && !written.has(file.slice(0, -3))) {
      rmSync(path.join(dir, file), { force: true });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const written = commands();
  sync(COMMANDS_DIR, written);
  console.log(`Wrote ${written.size} commands to .opencode/commands.`);
}
