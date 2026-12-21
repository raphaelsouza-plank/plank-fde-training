// `sync` writes every command before removing stale ones, so a failed run never leaves
// .opencode/commands/ empty. Each test works in a temporary directory of its own.

import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { sync } from "./sync-commands.mjs";

describe("sync", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "sync-commands-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes every command, then removes only stale ones", () => {
    writeFileSync(path.join(dir, "old.md"), "old");
    writeFileSync(path.join(dir, "keep.md"), "stale");
    writeFileSync(path.join(dir, "notes.txt"), "notes");

    sync(
      dir,
      new Map([
        ["keep", "x"],
        ["new", "y"],
      ]),
    );

    expect(readdirSync(dir).sort()).toEqual(["keep.md", "new.md", "notes.txt"]);
    expect(readFileSync(path.join(dir, "keep.md"), "utf8")).toBe("x");
    expect(readFileSync(path.join(dir, "new.md"), "utf8")).toBe("y");
  });

  it("creates the directory when it is missing", () => {
    const missing = path.join(dir, "commands");
    sync(missing, new Map([["a", "z"]]));
    expect(readdirSync(missing)).toEqual(["a.md"]);
  });
});
