# Agentic development

Three coding agents work on WorkBot: Claude Code, the Codex CLI and OpenCode. They share
one policy, kept in files, and one company brain. Open-ended work goes to Claude Code,
interactively. A task that a closed brief can describe goes to Codex or OpenCode, run
non-interactively. A closed brief names the exact files and fields.

## The policy in files

Each CLI reads the same guides, MCP servers and skills from its own files:
`.claude/settings.json`, `.codex/config.toml` and `opencode.jsonc`. "Where each CLI reads
its policy" in `AGENTS.md` has the table. None of the three CLIs' read tools
can open `.env` or `.env.local`, and the local MCP servers read `.env.local` themselves.
Only Codex enforces it at the operating system, in its sandbox; OpenCode's rules cover its
read tool and its shell, but code it edits can still run through an allowed check.
`pnpm test scripts` fails when the three drift apart, and also when the templates below
lose a required field or a section.

## The brain

`brain/` holds what the people and agents building WorkBot need to know and can't read
from one file: the product, the numbered architecture decisions, the customer, and how we
write. Read `brain/README.md` first, and cite the note you relied on, by its path or a
decision's number ("per D9"). WorkBot's assistant never reads the brain.

## From issue to merged pull request

1. **Issue.** File it with the Task form (`.github/ISSUE_TEMPLATE/task.yml`); blank
   issues are off.
2. **Brief.** Turn the criteria into a brief. Close it for Codex or OpenCode, naming every
   file, field and command to run. Start an open task in Claude Code's plan mode, which
   reads and plans before any edit, and keep the plan.
3. **Run.** Before each run, read the CLI's `--help`, since flags change between versions.
   - Codex: `codex exec --approve-for-me -C <repo> "<brief>" < /dev/null`.
   - OpenCode: `opencode run --auto -m <provider/model> "<brief>" < /dev/null`, run from
     the repo folder. `opencode models` lists the models you can use. `--auto` approves
     every rule that asks, so `opencode.jsonc` asks nothing of the shell: it runs only
     a fixed list of commands, the checks and read-only git, each exactly as written. A
     brief that needs another command needs it added to the list first. Its edits aren't limited, though, and an
     allowed check runs what it edited (a test, a script, a config), so `--auto` is not a
     sandbox: give it only a closed brief, read its diff before running anything, or run
     it in a fresh worktree (`--worktree`), which has no `.env.local`.
4. **Check.** Read the diff and run the commands yourself. Then commit, with a body that
   says which CLI wrote the change and from which brief, and gives its version, the model
   and the time. End the body with `Closes #<n>`. The code itself never names a tool, a
   session or a ticket.
5. **Pull request.** Fill in the template (`.github/pull_request_template.md`): the
   brief, the plan, a session line per CLI used, and the gate.

**The session-link convention.** None of the three CLIs gives a local session a public
URL. A Session link is therefore the line that reopens the session on this machine:
`claude --resume <id>`, `codex exec resume <id>` or `opencode -s <id>`.

## The day's 3 tasks

| Task                     | CLI and model             | Time                  | What happened                                                                                                                                                                                                                                                                                                                                          |
| ------------------------ | ------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The policy and the brain | Claude Code 2.1, Opus 5.5 | A session, 1 h 30 min | Open-ended work across the 3 CLIs' configs, the guides, the skills and `brain/`, done in two reviewed pull requests. It needed questions answered along the way: which servers to share, which permissions to deny, and where each decision came from.                                                                                                 |
| The templates            | Codex 0.178, gpt-6-luna   | 24 s                  | The 3 files matched the brief. The first run hung for 10 minutes on "Reading additional input from stdin", because `codex exec` reads stdin even when given a prompt. Closing stdin fixed it: a command-line failure, not a task failure. The brief asked for Session link as an input, which holds one line, so it was changed to a textarea by hand. |
| The configuration test   | OpenCode 2.6.1, Haiku 5.5 | 15 s                  | The 3 tests passed on the first write. It stopped instead of editing an older test that had the one ESLint warning, because the brief allowed no other change. Its code wasn't formatted with Prettier, since OpenCode has no format-on-edit hook here.                                                                                                |

**Faster or clearer.** Codex was the clearest: it showed the model, sandbox, approval
policy and session id before it began, and every command as it ran. OpenCode was the
fastest, and it kept to its brief, asking rather than editing past it. Claude Code was the
only one fit for the open task, because that task needed questions, a plan and judgment,
not seconds. Both of the fast runs depended on a closed brief, and a gap in a brief
became a gap in the result: the one-line Session link, and the missing Prettier step.

## Check that a CLI picks the policy up

- **Claude Code:** `/permissions` lists the project's allow and deny rules. Asking it to
  read `.env.local` is refused by `Read(**/.env.local)`.
- **Codex:** `codex sandbox --permission-profile workbot -C . -- cat .env.local` fails with
  "Operation not permitted", while `.env.example` still reads. The header of
  `codex exec` shows `approval: on-request` and the sandbox.
- **OpenCode:** `opencode debug config` lists its config sources with the rules each
  sets. The read rules deny `*.env` and `*.env.*` but `*.env.example`, grep is denied,
  and the shell rules allow only the fixed commands.

## Layout

One terminal, Rex, with a pane per agent:

- Claude Code, interactive.
- The Codex and OpenCode runs, each with its brief.
- The brain's Markdown, open in a pane for reading.

Chrome, which the agents drive, sits beside it.
