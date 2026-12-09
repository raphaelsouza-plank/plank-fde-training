import { EventEmitter } from "node:events";
import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import {
  claudeCli,
  CLAUDE_CLI_MODELS,
  type Spawn,
  transcript,
} from "@/lib/providers";

type Run = { command: string; args: string[]; cwd: string; stdin: string };

/**
 * A fake `spawn`: records the command, its arguments and what was written to stdin, then
 * prints `lines` on stdout, `stderr` on stderr, and exits with `code`. `error` makes the
 * spawn itself fail (e.g. ENOENT, CLI not installed).
 */
function fakeSpawn(
  lines: object[],
  options: {
    code?: number;
    stderr?: string;
    error?: NodeJS.ErrnoException;
  } = {},
) {
  const runs: Run[] = [];
  const spawn: Spawn = (command, args, spawnOptions) => {
    const child = new EventEmitter() as EventEmitter &
      Record<string, PassThrough>;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    Object.assign(child, { stdin, stdout, stderr });
    const run: Run = { command, args, cwd: spawnOptions.cwd, stdin: "" };
    runs.push(run);
    stdin.on("data", (chunk: Buffer) => (run.stdin += chunk.toString()));
    setImmediate(() => {
      if (options.error) {
        stdout.end();
        stderr.end();
        child.emit("error", options.error);
        child.emit("close", -2);
        return;
      }
      for (const line of lines) stdout.write(`${JSON.stringify(line)}\n`);
      if (options.stderr) stderr.write(options.stderr);
      stdout.end();
      stderr.end();
      setImmediate(() => child.emit("close", options.code ?? 0));
    });
    return child as unknown as ReturnType<Spawn>;
  };
  return { spawn, runs };
}

const delta = (text: string) => ({
  type: "stream_event",
  event: {
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text },
  },
});

const RESULT = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Hello there!",
  total_cost_usd: 0.0001,
  usage: {
    input_tokens: 20,
    cache_read_input_tokens: 100,
    cache_creation_input_tokens: 5,
    output_tokens: 7,
  },
};

const REPLY = [
  { type: "system", subtype: "init", model: "claude-haiku-5-5" },
  delta("Hello"),
  delta(" there!"),
  RESULT,
];

const COMPLETION = {
  system: "Be brief.",
  messages: [{ role: "user" as const, content: "Say hello." }],
};

describe("claudeCli", () => {
  it("offers haiku first, then sonnet and opus, billed to the subscription", () => {
    const provider = claudeCli();
    expect(provider.name).toBe("claude");
    expect(provider.models.map((model) => model.id)).toEqual([
      "haiku",
      "sonnet",
      "opus",
    ]);
    expect(
      CLAUDE_CLI_MODELS.every((model) => model.billing === "subscription"),
    ).toBe(true);
    expect(provider.accepts).toEqual([]);
  });

  it("runs claude -p with stream-json, the model, the system prompt, no tools and no session", async () => {
    const { spawn, runs } = fakeSpawn(REPLY);
    await claudeCli({ spawn, cwd: "/tmp/empty" }).stream(COMPLETION, {
      text: () => {},
    });
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ command: "claude", cwd: "/tmp/empty" });
    expect(runs[0]!.args).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--model",
      "haiku",
      "--system-prompt",
      "Be brief.",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
    ]);
    expect(runs[0]!.stdin).toBe("Say hello.");
  });

  it("runs each call in a fresh private folder, and removes it afterwards", async () => {
    const { spawn, runs } = fakeSpawn(REPLY);
    const seen: { exists: boolean; mode: number }[] = [];
    const watched: typeof spawn = (command, args, options) => {
      const stat = statSync(options.cwd);
      seen.push({ exists: stat.isDirectory(), mode: stat.mode & 0o777 });
      return spawn(command, args, options);
    };
    const provider = claudeCli({ spawn: watched });
    await provider.stream(COMPLETION, { text: () => {} });
    await provider.stream(COMPLETION, { text: () => {} });

    expect(runs[0]!.cwd.startsWith(`${tmpdir()}/workbot-claude-`)).toBe(true);
    expect(runs[1]!.cwd).not.toBe(runs[0]!.cwd);
    expect(seen).toEqual([
      { exists: true, mode: 0o700 },
      { exists: true, mode: 0o700 },
    ]);
    expect(runs.map((run) => existsSync(run.cwd))).toEqual([false, false]);
  });

  it("removes its folder when the CLI fails too", async () => {
    const { spawn, runs } = fakeSpawn([], { code: 1, stderr: "boom\n" });
    await expect(
      claudeCli({ spawn }).stream(COMPLETION, { text: () => {} }),
    ).rejects.toThrow("exited with code 1");
    expect(existsSync(runs[0]!.cwd)).toBe(false);
  });

  it("sends the whole conversation on stdin, as a transcript", async () => {
    const { spawn, runs } = fakeSpawn(REPLY);
    const messages = [
      { role: "user" as const, content: "My name is Ana." },
      { role: "assistant" as const, content: "Nice to meet you, Ana." },
      { role: "user" as const, content: "What is my name?" },
    ];
    await claudeCli({ spawn }).stream(
      { system: "Be brief.", model: "sonnet", messages },
      { text: () => {} },
    );
    expect(runs[0]!.stdin).toBe(transcript(messages));
    expect(runs[0]!.stdin).toBe(
      [
        "The conversation so far, oldest first:",
        "User: My name is Ana.",
        "Assistant: Nice to meet you, Ana.",
        "User: What is my name?",
        "Reply as the assistant to the user's last message.",
      ].join("\n\n"),
    );
    const system = runs[0]!.args[runs[0]!.args.indexOf("--system-prompt") + 1];
    expect(system).toMatch(
      /^Be brief\.\n\nThe user's message holds the conversation/,
    );
    expect(runs[0]!.args).toContain("sonnet");
  });

  it("streams the text deltas in order and takes usage from the result event", async () => {
    const { spawn } = fakeSpawn(REPLY);
    const texts: string[] = [];
    const usage = await claudeCli({ spawn }).stream(COMPLETION, {
      text: (text) => texts.push(text),
    });
    expect(texts).toEqual(["Hello", " there!"]);
    expect(usage).toEqual({ inputTokens: 125, outputTokens: 7 });
  });

  it("falls back to the result text when no deltas arrive", async () => {
    const { spawn } = fakeSpawn([RESULT]);
    const texts: string[] = [];
    await claudeCli({ spawn }).stream(COMPLETION, {
      text: (text) => texts.push(text),
    });
    expect(texts).toEqual(["Hello there!"]);
  });

  it("rejects an is_error result with its message", async () => {
    const { spawn } = fakeSpawn(
      [
        {
          type: "result",
          subtype: "success",
          is_error: true,
          result: "Not logged in · Please run /login",
        },
      ],
      { code: 1 },
    );
    await expect(
      claudeCli({ spawn }).stream(COMPLETION, { text: () => {} }),
    ).rejects.toThrow(
      "The Claude CLI failed: Not logged in · Please run /login",
    );
  });

  it("rejects a non-zero exit with the last line of stderr", async () => {
    const { spawn } = fakeSpawn([], {
      code: 2,
      stderr: "warming up\nerror: unknown option '--bogus'\n",
    });
    await expect(
      claudeCli({ spawn }).stream(COMPLETION, { text: () => {} }),
    ).rejects.toThrow(
      "The Claude CLI exited with code 2: error: unknown option '--bogus'",
    );
  });

  it("says how to install the CLI when it is missing", async () => {
    const error = Object.assign(new Error("spawn claude ENOENT"), {
      code: "ENOENT",
    });
    const { spawn } = fakeSpawn([], { error });
    await expect(
      claudeCli({ spawn }).stream(COMPLETION, { text: () => {} }),
    ).rejects.toThrow("The claude command was not found. Install Claude Code");
  });

  it("rejects a run that ends without a result", async () => {
    const { spawn } = fakeSpawn([delta("Hel")]);
    await expect(
      claudeCli({ spawn }).stream(COMPLETION, { text: () => {} }),
    ).rejects.toThrow("The Claude CLI ended without a result.");
  });

  it("rejects an unknown model, effort or temperature without running the CLI", async () => {
    const { spawn, runs } = fakeSpawn(REPLY);
    const provider = claudeCli({ spawn });
    await expect(
      provider.stream(
        { ...COMPLETION, model: "claude-haiku-5-5" },
        { text: () => {} },
      ),
    ).rejects.toThrow('Unknown claude model "claude-haiku-5-5"');
    await expect(
      provider.stream({ ...COMPLETION, effort: "low" }, { text: () => {} }),
    ).rejects.toThrow("accepts neither effort nor temperature");
    await expect(
      provider.stream({ ...COMPLETION, temperature: 0.2 }, { text: () => {} }),
    ).rejects.toThrow("accepts neither effort nor temperature");
    expect(runs).toHaveLength(0);
  });
});
