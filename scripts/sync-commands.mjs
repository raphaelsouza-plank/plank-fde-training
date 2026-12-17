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

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SKILLS_DIR = path.join(ROOT, ".claude", "skills");
export const COMMANDS_DIR = path.join(ROOT, ".opencode", "commands");

/** A skill's OpenCode command: its description as the front matter, then its body. */
export function commandOf(name, skill) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(skill);
  if (!match) throw new Error(`${name}: SKILL.md has no front matter`);
  const [, frontMatter, body] = match;
  const field = (key) =>
    frontMatter
      .split("\n")
      .find((line) => line.startsWith(`${key}: `))
      ?.slice(key.length + 2);
  if (field("name") !== name) {
    throw new Error(`${name}: the skill's name must be its folder's, ${name}`);
  }
  const description = field("description");
  if (!description) throw new Error(`${name}: SKILL.md has no description`);
  // The value is copied as the skill writes it, quotes included, so it stays valid YAML.
  return `---\ndescription: ${description}\n---\n${body}`;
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const written = commands();
  // Rewrites the directory, so a removed skill's command goes too.
  rmSync(COMMANDS_DIR, { recursive: true, force: true });
  mkdirSync(COMMANDS_DIR, { recursive: true });
  for (const [name, command] of written) {
    writeFileSync(path.join(COMMANDS_DIR, `${name}.md`), command);
  }
  console.log(`Wrote ${written.size} commands to .opencode/commands.`);
}
