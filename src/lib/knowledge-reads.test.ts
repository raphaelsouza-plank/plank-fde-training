// The assistant answers only from content/knowledge/: every file the knowledge base
// opens, for the chat's tools, the terminal and the search index alike, sits under that
// folder, so nothing under brain/ (the team's own notes) can reach it. find and
// indexKnowledge read their documents through readKnowledge, which this test calls.

import path from "node:path";

import { describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => [] as string[]);

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const record =
    <A extends unknown[], R>(read: (file: string, ...rest: A) => R) =>
    (file: string, ...rest: A) => {
      opened.push(String(file));
      return read(file, ...rest);
    };
  const readdirSync = record(fs.readdirSync as (file: string) => string[]);
  const readFileSync = record(
    fs.readFileSync as (file: string, options: string) => string,
  );
  const statSync = record(
    fs.statSync as (file: string) => import("node:fs").Stats,
  );
  return {
    ...fs,
    default: { ...fs, readdirSync, readFileSync, statSync },
    readdirSync,
    readFileSync,
    statSync,
  };
});

const { getDocument, grep, listDocuments, readKnowledge } =
  await import("./knowledge");

describe("the knowledge base's reads", () => {
  it("open files under content/knowledge/ only", () => {
    // What the modules read as they loaded, such as the customer's file, is not a knowledge read.
    opened.length = 0;
    readKnowledge();
    listDocuments();
    getDocument("policies/refunds");
    grep("refund");
    const root = path.join(process.cwd(), "content", "knowledge") + path.sep;
    expect(opened.length).toBeGreaterThan(50);
    expect(opened.filter((file) => !file.startsWith(root))).toEqual([]);
  });
});
