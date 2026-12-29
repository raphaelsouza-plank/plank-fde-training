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
import { parse } from "yaml";

import { COMMANDS_DIR, SKILLS_DIR, commands } from "./sync-commands.mjs";

const ROOT = path.join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

type Server = { command: string[] };
type Servers = Record<string, Server>;

/** opencode.jsonc, comments and trailing commas allowed. */
function parseJsonc(text: string) {
  const { config, error } = ts.parseConfigFileTextToJson(
    "opencode.jsonc",
    text,
  );
  if (error) throw new Error(`opencode.jsonc: ${String(error.messageText)}`);
  return config as {
    instructions: string[];
    mcp: Record<string, Record<string, unknown>>;
    permission: {
      edit: Record<string, string>;
      bash: Record<string, string>;
      grep: string;
      read: Record<string, string>;
    };
  };
}

/**
 * The TOML tables of .codex/config.toml, as [header, key = value lines]. The file uses
 * only one-line strings, string arrays, numbers and booleans, which JSON reads too.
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

// Each configuration, read and parsed once.
const mcpJson = JSON.parse(read(".mcp.json")) as {
  mcpServers: Record<string, Record<string, unknown>>;
};
const codex = tables(read(".codex/config.toml"));
const codexTable = (header: string) =>
  codex.find(([name]) => name === header)?.[1];
const openCode = parseJsonc(read("opencode.jsonc"));
const skills = [...commands().keys()];

/** The AGENTS.md and CLAUDE.md files git would track, in one listing. */
const guideFiles = execFileSync(
  "git",
  [
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "*AGENTS.md",
    "*CLAUDE.md",
  ],
  { cwd: ROOT, encoding: "utf8" },
)
  .split("\n")
  .filter(Boolean)
  .sort();
/** Every AGENTS.md below the root. */
const nestedGuides = guideFiles.filter(
  (file) => path.basename(file) === "AGENTS.md" && file !== "AGENTS.md",
);
/** Every CLAUDE.md: each only points Claude Code to an AGENTS.md. */
const claudeFiles = guideFiles.filter(
  (file) => path.basename(file) === "CLAUDE.md",
);

/**
 * Each CLI's servers as command arrays. An entry with any other key (an env map, a
 * header, a URL) throws: a server's secrets come from .env.local, never a config.
 */
function serversOf(
  file: string,
  entries: [string, Record<string, unknown>][],
  keys: string[],
): Servers {
  return Object.fromEntries(
    entries.map(([name, entry]) => {
      expect(Object.keys(entry).sort(), `${file}: ${name}`).toEqual(keys);
      const command =
        typeof entry.command === "string"
          ? [entry.command, ...(entry.args as string[])]
          : (entry.command as string[]);
      return [name, { command }];
    }),
  );
}

const servers = {
  claude: serversOf(".mcp.json", Object.entries(mcpJson.mcpServers), [
    "args",
    "command",
  ]),
  codex: serversOf(
    ".codex/config.toml",
    codex
      .filter(([header]) => header.startsWith("mcp_servers."))
      .map(([header, keys]) => [header.slice("mcp_servers.".length), keys]),
    ["args", "command"],
  ),
  openCode: serversOf("opencode.jsonc", Object.entries(openCode.mcp), [
    "command",
    "type",
  ]),
};

/** The servers that are missing from a configuration or run differently there. */
function drift(all: Record<string, Servers>): string[] {
  const configs = Object.values(all);
  const names = new Set(configs.flatMap((config) => Object.keys(config)));
  return [...names]
    .filter((name) =>
      configs.some(
        (config) =>
          JSON.stringify(config[name]) !== JSON.stringify(configs[0][name]),
      ),
    )
    .sort();
}

describe("the MCP servers", () => {
  it("are workbot-database and workbot-posthog, the same and run the same way in all three", () => {
    expect(Object.keys(servers.claude).sort()).toEqual([
      "workbot-database",
      "workbot-posthog",
    ]);
    expect(drift(servers)).toEqual([]);
    for (const [name, entry] of Object.entries(openCode.mcp)) {
      expect(entry.type, `${name} runs over stdio`).toBe("local");
    }
  });

  it("drift when one configuration lacks a server or runs it differently", () => {
    const { "workbot-posthog": _, ...withoutPosthog } = servers.codex;
    expect(drift({ ...servers, codex: withoutPosthog })).toEqual([
      "workbot-posthog",
    ]);
    expect(
      drift({
        ...servers,
        openCode: {
          ...servers.openCode,
          "workbot-database": { command: ["node", "mcp/database.ts"] },
        },
      }),
    ).toEqual(["workbot-database"]);
  });

  it("read .env.local through their pnpm scripts, never a secret written in a config", () => {
    const { scripts } = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    for (const { command } of Object.values(servers.claude)) {
      expect(command.slice(0, 2)).toEqual(["pnpm", "-s"]);
      expect(scripts[command[2]]).toMatch(
        /^node --env-file-if-exists=\.env\.local /,
      );
    }
    for (const file of [".mcp.json", ".codex/config.toml", "opencode.jsonc"]) {
      expect(read(file), file).not.toMatch(
        /sk-|phx_|postgres(ql)?:\/\/|Bearer /,
      );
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

  it("each has a one-line CLAUDE.md beside it, and no CLAUDE.md is a guide of its own", () => {
    // A guide written only as CLAUDE.md would reach Claude Code alone.
    expect(claudeFiles).toEqual(
      nestedGuides.map((guide) => path.join(path.dirname(guide), "CLAUDE.md")),
    );
    for (const file of claudeFiles) {
      expect(read(file), file).toBe("@AGENTS.md\n");
    }
  });

  it("are OpenCode instructions, with brain/README.md, which exists", () => {
    expect([...openCode.instructions].sort()).toEqual(
      [...nestedGuides, "brain/README.md"].sort(),
    );
    expect(read("brain/README.md")).toMatch(/^# Company brain\n/);
  });
});

describe("the skills", () => {
  it("are all 11, each enabled in Codex by name", () => {
    expect(skills).toHaveLength(11);
    const entries = codex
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
    expect(readdirSync(COMMANDS_DIR).sort()).toEqual(
      skills.map((name) => `${name}.md`),
    );
    for (const [name, command] of commands()) {
      expect(
        readFileSync(path.join(COMMANDS_DIR, `${name}.md`), "utf8"),
        name,
      ).toBe(command);
    }
  });

  it("stack a ticket with --base: the loop passes it on, /setup branches from it, /deliver targets it, main by default", () => {
    const skill = (name: string) => read(`.claude/skills/${name}/SKILL.md`);
    const loop = skill("development-loop");
    for (const step of ["/setup WB-N", "/implement WB-N", "/deliver WB-N"]) {
      expect(loop, step).toMatch(
        new RegExp(`${step}[^\\n]*\\(with \`--base <branch>\` when given\\)`),
      );
    }
    for (const name of ["setup", "implement", "deliver"]) {
      expect(skill(name), name).toMatch(/--base <branch>/);
    }
    const setup = skill("setup");
    expect(setup).toContain("git switch --no-track -c <branch> origin/<base>");
    expect(setup).toContain("(`origin/main` without `--base`)");
    const deliver = skill("deliver");
    expect(deliver).toContain("`gh pr create --base <base>`");
    expect(deliver).toContain("Without it the base is `main`.");
    expect(deliver).not.toContain("gh pr create --base main");
  });

  it("carry only the front matter OpenCode documents", () => {
    for (const command of commands().values()) {
      const [, frontMatter] = command.split("---\n");
      expect(Object.keys(parse(frontMatter) as object)).toEqual([
        "description",
      ]);
    }
  });
});

/** OpenCode's decision for a subject: the last rule whose pattern matches it wins. */
const decide = (subject: string, rules: Record<string, string>) =>
  Object.entries(rules)
    .filter(([pattern]) =>
      new RegExp(
        `^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[\\s\\S]*")}$`,
      ).test(subject),
    )
    .at(-1)?.[1];

/** Next.js's env files besides .env and .env.local, as Claude Code and Codex name them. */
const otherEnvFiles = [
  "**/.env.development",
  "**/.env.production",
  "**/.env.test",
  "**/.env.*.local",
];

describe("the permissions", () => {
  it("deny Next.js's other env files to each CLI, but .env.example", () => {
    const { permissions } = JSON.parse(read(".claude/settings.json")) as {
      permissions: { deny: string[] };
    };
    expect(permissions.deny).toEqual(
      expect.arrayContaining([
        "Read(**/.env.production)",
        "Read(**/.env.*.local)",
      ]),
    );
    expect(
      codexTable('permissions.workbot.filesystem.":workspace_roots"'),
    ).toHaveProperty(["**/.env.production"], "deny");
    const { edit } = openCode.permission;
    expect(typeof edit).toBe("object");
    expect(decide(".env.production", edit)).toBe("deny");
    expect(decide("site/.env.local", edit)).toBe("deny");
    expect(decide(".env.example", edit)).toBe("allow");
    // None of the patterns reaches .env.example.
    for (const rule of permissions.deny)
      expect(rule, rule).not.toMatch(/example/);
  });

  it("let Claude Code run the checks and read-only git, and deny the env files and rm -rf", () => {
    const { permissions } = JSON.parse(read(".claude/settings.json")) as {
      permissions: { allow: string[]; deny: string[] };
    };
    expect(permissions.allow).toEqual(
      expect.arrayContaining(["Bash(pnpm check)", "Bash(pnpm test scripts)"]),
    );
    // No rule takes free arguments but git status, which writes nothing: vitest's
    // --outputFile, like git log's --output, writes any file.
    expect(permissions.allow.filter((rule) => rule.endsWith(":*)"))).toEqual([
      "Bash(git status:*)",
    ]);
    // Read-only git only, in fixed forms: git diff, log and show with free arguments can
    // print an untracked env file (`git diff --no-index /dev/null .env.local`) or write
    // any file (`git log --output=<file>`, which git also takes shortened as --out).
    // git blame isn't allowed: `git blame --contents .env.local` prints the file.
    expect(
      permissions.allow.filter((rule) => rule.startsWith("Bash(git")),
    ).toEqual([
      "Bash(git status:*)",
      "Bash(git diff)",
      "Bash(git diff --stat)",
      "Bash(git diff --cached)",
      "Bash(git diff origin/main...HEAD)",
      "Bash(git log)",
      "Bash(git log --oneline)",
      "Bash(git log --oneline -20)",
      "Bash(git log origin/main..HEAD)",
      "Bash(git log --oneline origin/main..HEAD)",
      "Bash(git show)",
      "Bash(git show --stat)",
      "Bash(git show HEAD)",
      "Bash(git show --stat HEAD)",
      "Bash(git branch --show-current)",
    ]);
    expect(permissions.deny).toEqual(
      expect.arrayContaining([
        "Read(**/.env)",
        "Read(**/.env.local)",
        ...otherEnvFiles.map((file) => `Read(${file})`),
        "Bash(rm -rf:*)",
      ]),
    );
  });

  it("make Codex ask on request, under a profile that denies the env files", () => {
    expect(codexTable("")).toEqual({
      approval_policy: "on-request",
      project_doc_max_bytes: 131072,
      default_permissions: "workbot",
    });
    expect(codexTable("permissions.workbot")).toEqual({
      extends: ":workspace",
    });
    expect(
      codexTable('permissions.workbot.filesystem.":workspace_roots"'),
    ).toEqual(
      Object.fromEntries(
        ["**/.env", "**/.env.local", ...otherEnvFiles].map((file) => [
          file,
          "deny",
        ]),
      ),
    );
  });

  it("let OpenCode edit and run only the checks and read-only git, and deny env files to its read and edit tools but .env.example", () => {
    const { permission } = openCode;
    expect(permission.grep).toBe("deny");
    // Edits and reads keep env files out the same way, rules in the same order.
    expect(Object.entries(permission.edit)).toEqual(
      Object.entries(permission.read),
    );
    // opencode run --auto approves every ask, so the shell asks nothing: it runs only
    // fixed commands, and any other, an allowed one with more flags included, is denied.
    const shell = (command: string) => decide(command, permission.bash);
    expect(Object.keys(permission.bash)).toEqual([
      "*",
      "pnpm check",
      "pnpm lint",
      "pnpm typecheck",
      "pnpm test:unit",
      "pnpm test scripts",
      "pnpm exec vitest run scripts/agent-config.test.ts",
      "pnpm exec eslint --max-warnings 0 scripts",
      "git status",
      "git diff",
      "git diff --stat",
      "git log --oneline",
    ]);
    for (const command of Object.keys(permission.bash).slice(1))
      expect(shell(command), command).toBe("allow");
    for (const command of [
      "cat .env.local",
      "cat .e*",
      "rm -rf brain",
      "pnpm test; ls ~",
      "git status\ncat .e*",
      "git diff --no-index /dev/null .e*",
      "git log -p --output=/tmp/out",
      "pnpm exec prettier --write /tmp/file",
      "pnpm exec eslint --max-warnings 0 scripts --fix /tmp",
      "pnpm test:live",
    ])
      expect(shell(command), JSON.stringify(command)).toBe("deny");
    const file = (name: string) => decide(name, permission.read);
    expect(file(".env")).toBe("deny");
    expect(file(".env.local")).toBe("deny");
    expect(file("site/.env.local")).toBe("deny");
    expect(file(".env.example")).toBe("allow");
    expect(file("src/lib/config.ts")).toBe("allow");
  });
});

describe("the templates", () => {
  it("give the task issue six fields in order, with only the goal, the acceptance criteria and the test required", () => {
    const { body } = parse(read(".github/ISSUE_TEMPLATE/task.yml")) as {
      body: {
        type: string;
        attributes: { label: string };
        validations?: { required?: boolean };
      }[];
    };
    expect(body.map((field) => field.attributes.label)).toEqual([
      "Goal",
      "Acceptance criteria",
      "Constraints",
      "Related code and docs",
      "Test",
      "Session link",
    ]);
    // Free text, several lines each: a session link is one line per CLI used.
    expect(body.every((field) => field.type === "textarea")).toBe(true);
    expect(body.map((field) => field.validations?.required === true)).toEqual([
      true,
      true,
      false,
      false,
      true,
      false,
    ]);
  });

  it("turn off blank issues in the issue chooser", () => {
    expect(parse(read(".github/ISSUE_TEMPLATE/config.yml"))).toHaveProperty(
      "blank_issues_enabled",
      false,
    );
  });

  it("give the pull request template its four sections in order, with Closes # in the brief", () => {
    const text = read(".github/pull_request_template.md");
    expect(text.split("\n").filter((line) => line.startsWith("## "))).toEqual([
      "## Brief",
      "## Plan",
      "## Session",
      "## Checks",
    ]);
    expect(
      text.slice(text.indexOf("## Brief"), text.indexOf("## Plan")),
    ).toContain("Closes #");
  });
});
