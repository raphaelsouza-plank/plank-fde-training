// Keeps the three agent CLIs' project configurations in step: Claude Code
// (.mcp.json, .claude/settings.json, CLAUDE.md), Codex (.codex/config.toml) and
// OpenCode (opencode.jsonc, .opencode/commands). A server, a folder guide or a skill that
// one of them has and another lacks fails here, and so does a rule that lets one read an
// env file.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { COMMANDS_DIR, SKILLS_DIR, commands } from "./sync-commands.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

type Server = { command: string[] };

/** .mcp.json's servers, as command arrays. */
function claudeServers(text: string): Record<string, Server> {
  const { mcpServers } = JSON.parse(text) as {
    mcpServers: Record<string, { command: string; args?: string[] }>;
  };
  return Object.fromEntries(
    Object.entries(mcpServers).map(([name, s]) => [
      name,
      { command: [s.command, ...(s.args ?? [])] },
    ]),
  );
}

/** opencode.jsonc, comments and trailing commas allowed. */
function openCode(text: string) {
  const { config, error } = ts.parseConfigFileTextToJson(
    "opencode.jsonc",
    text,
  );
  if (error) throw new Error(`opencode.jsonc: ${String(error.messageText)}`);
  return config as {
    instructions: string[];
    mcp: Record<string, { type: string; command: string[] }>;
    permission: { edit: string; bash: string; read: Record<string, string> };
  };
}

function openCodeServers(text: string): Record<string, Server> {
  return Object.fromEntries(
    Object.entries(openCode(text).mcp).map(([name, s]) => {
      expect(s.type, `${name} runs over stdio`).toBe("local");
      return [name, { command: s.command }];
    }),
  );
}

/**
 * The TOML tables of .codex/config.toml, as [header, key = value lines]. The file uses
 * only one-line strings, string arrays and booleans, which JSON reads too.
 */
function tables(text: string): [string, Record<string, unknown>][] {
  const out: [string, Record<string, unknown>][] = [["", {}]];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[\[?(.+?)\]\]?$/.exec(line);
    if (header) {
      out.push([header[1], {}]);
      continue;
    }
    const pair = /^("[^"]+"|[\w-]+) = (.+)$/.exec(line);
    if (!pair) throw new Error(`.codex/config.toml: can't read "${line}"`);
    out.at(-1)![1][pair[1].replaceAll('"', "")] = JSON.parse(pair[2]);
  }
  return out;
}

function codexServers(text: string): Record<string, Server> {
  return Object.fromEntries(
    tables(text)
      .filter(([header]) => header.startsWith("mcp_servers."))
      .map(([header, keys]) => [
        header.slice("mcp_servers.".length),
        {
          command: [keys.command as string, ...((keys.args as string[]) ?? [])],
        },
      ]),
  );
}

const skills = readdirSync(SKILLS_DIR).sort();

/** Every AGENTS.md below the root that git would track. */
const nestedGuides = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "*AGENTS.md"],
  { cwd: ROOT, encoding: "utf8" },
)
  .split("\n")
  .filter((file) => file && file !== "AGENTS.md")
  .sort();

describe("the MCP servers", () => {
  it("are the same in .mcp.json, .codex/config.toml and opencode.jsonc, with the same commands", () => {
    const claude = claudeServers(read(".mcp.json"));
    expect(Object.keys(claude).sort()).toEqual([
      "workbot-database",
      "workbot-posthog",
    ]);
    expect(codexServers(read(".codex/config.toml"))).toEqual(claude);
    expect(openCodeServers(read("opencode.jsonc"))).toEqual(claude);
  });

  it("fails when one configuration lacks a server the others have", () => {
    const codex = read(".codex/config.toml").replace(
      /\[mcp_servers\.workbot-posthog\][^[]*/,
      "",
    );
    expect(codexServers(codex)).not.toEqual(claudeServers(read(".mcp.json")));
  });

  it("read .env.local through their pnpm scripts, never a secret written in a config", () => {
    const scripts = (
      JSON.parse(read("package.json")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    for (const [, command] of Object.entries(
      claudeServers(read(".mcp.json")),
    )) {
      expect(command.command.slice(0, 2)).toEqual(["pnpm", "-s"]);
      expect(scripts[command.command[2]]).toMatch(
        /^node --env-file-if-exists=\.env\.local /,
      );
    }
    for (const file of [".mcp.json", ".codex/config.toml", "opencode.jsonc"]) {
      const text = read(file);
      expect(text, file).not.toMatch(
        /\b(env|environment|env_vars|headers)\b\s*[=:]/,
      );
      expect(text, file).not.toMatch(/sk-|phx_|postgres(ql)?:\/\/|Bearer /);
    }
  });
});

describe("the folder guides", () => {
  it("are the nested AGENTS.md files: site/, src/app/api/ and content/knowledge/", () => {
    expect(nestedGuides).toEqual([
      "content/knowledge/AGENTS.md",
      "site/AGENTS.md",
      "src/app/api/AGENTS.md",
    ]);
  });

  it("each has a one-line CLAUDE.md beside it that points Claude Code to it", () => {
    for (const guide of nestedGuides) {
      expect(read(path.join(path.dirname(guide), "CLAUDE.md")), guide).toBe(
        "@AGENTS.md\n",
      );
    }
  });

  it("are OpenCode instructions, with brain/README.md", () => {
    expect([...openCode(read("opencode.jsonc")).instructions].sort()).toEqual(
      [...nestedGuides, "brain/README.md"].sort(),
    );
    // Every instruction is a file that exists.
    for (const file of openCode(read("opencode.jsonc")).instructions)
      read(file);
  });
});

describe("the skills", () => {
  it("are all 10, each enabled in Codex by name", () => {
    expect(skills).toHaveLength(10);
    const entries = tables(read(".codex/config.toml"))
      .filter(([header]) => header === "skills.config")
      .map(([, keys]) => keys);
    expect(entries).toEqual(skills.map((name) => ({ name, enabled: true })));
  });

  it("reach Codex through .agents/skills, a link to .claude/skills", () => {
    expect(realpathSync(path.join(ROOT, ".agents", "skills"))).toBe(
      realpathSync(SKILLS_DIR),
    );
  });

  it("are OpenCode commands exactly as pnpm sync:commands writes them", () => {
    const expected = commands();
    expect(readdirSync(COMMANDS_DIR).sort()).toEqual(
      skills.map((name) => `${name}.md`),
    );
    for (const [name, command] of expected) {
      expect(
        readFileSync(path.join(COMMANDS_DIR, `${name}.md`), "utf8"),
        name,
      ).toBe(command);
    }
  });

  it("carry only the front matter OpenCode documents", () => {
    for (const command of commands().values()) {
      const frontMatter = command.split("\n---\n")[0].split("\n").slice(1);
      expect(frontMatter.map((line) => line.split(":")[0])).toEqual([
        "description",
      ]);
    }
  });
});

describe("the permissions", () => {
  it("let Claude Code run the checks and read-only git, and deny .env.local and rm -rf", () => {
    const { permissions } = JSON.parse(read(".claude/settings.json")) as {
      permissions: { allow: string[]; deny: string[] };
    };
    expect(permissions.allow).toEqual(
      expect.arrayContaining([
        "Bash(pnpm check)",
        "Bash(pnpm test scripts)",
        "Bash(git status:*)",
        "Bash(git diff:*)",
        "Bash(git log:*)",
      ]),
    );
    // Read-only git only: nothing that commits, pushes, resets or deletes.
    for (const rule of permissions.allow.filter((r) =>
      r.startsWith("Bash(git"),
    )) {
      expect(rule).toMatch(
        /^Bash\(git (status|diff|log|show|blame|branch --show-current)/,
      );
    }
    expect(permissions.deny).toEqual(
      expect.arrayContaining(["Read(**/.env.local)", "Bash(rm -rf:*)"]),
    );
  });

  it("make Codex ask on request, under a profile that denies the env files", () => {
    const codex = Object.fromEntries(tables(read(".codex/config.toml")));
    expect(codex[""]).toEqual({
      approval_policy: "on-request",
      project_doc_max_bytes: 131072,
      default_permissions: "workbot",
    });
    expect(codex["permissions.workbot"]).toEqual({ extends: ":workspace" });
    expect(codex['permissions.workbot.filesystem.":workspace_roots"']).toEqual({
      "**/.env": "deny",
      "**/.env.local": "deny",
    });
    // The older sandbox_mode would switch the profile off.
    expect(read(".codex/config.toml")).not.toMatch(/^sandbox_mode/m);
  });

  it("let OpenCode edit, ask before a shell command, and deny reading env files but .env.example", () => {
    const { permission } = openCode(read("opencode.jsonc"));
    expect(permission.edit).toBe("allow");
    expect(permission.bash).toBe("ask");
    // The last matching rule wins.
    const decide = (file: string) =>
      Object.entries(permission.read)
        .filter(([pattern]) =>
          new RegExp(
            `^${pattern.replaceAll(".", "\\.").replaceAll("*", ".*")}$`,
          ).test(file),
        )
        .at(-1)?.[1];
    expect(decide(".env")).toBe("deny");
    expect(decide(".env.local")).toBe("deny");
    expect(decide("site/.env.local")).toBe("deny");
    expect(decide(".env.example")).toBe("allow");
    expect(decide("src/lib/config.ts")).toBe("allow");
  });
});
