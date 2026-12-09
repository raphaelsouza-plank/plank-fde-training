import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { query } from "@/lib/db";
import {
  calculator,
  createTools,
  getTools,
  readUrl,
  saveNoteTool,
  tool,
  webSearch,
} from "@/lib/tools";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("tool", () => {
  it("derives the JSON Schema from the input schema and passes parsed input to run", async () => {
    const echo = tool({
      name: "echo",
      description: "Echoes. Call it to test.",
      input: z.object({ times: z.number().int().describe("How many times") }),
      // `times` is typed as a number here, from the schema.
      run: ({ times }) => "hi ".repeat(times).trim(),
    });

    expect(echo.inputSchema).toMatchObject({
      type: "object",
      properties: { times: { type: "integer", description: "How many times" } },
      required: ["times"],
    });
    expect(await echo.run(echo.input.parse({ times: 2 }))).toBe("hi hi");
    expect(echo.input.safeParse({ times: "2" }).success).toBe(false);
  });
});

describe("the registry", () => {
  it("has calculator, read_url and save_note when no Brave key is set", () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", undefined);
    expect(getTools().map((entry) => entry.name)).toEqual([
      "calculator",
      "read_url",
      "save_note",
    ]);
  });

  it("adds web_search when BRAVE_SEARCH_API_KEY is set", () => {
    vi.stubEnv("BRAVE_SEARCH_API_KEY", "BSA-test");
    expect(getTools().map((entry) => entry.name)).toEqual([
      "calculator",
      "read_url",
      "save_note",
      "web_search",
    ]);
    expect(createTools({ braveSearchApiKey: null })).toHaveLength(3);
  });

  it("gives every tool a description that says when to call it, and an object schema", () => {
    for (const entry of createTools({ braveSearchApiKey: "k" })) {
      expect(entry.description).toMatch(/Call it (for|when|only when)/);
      expect(entry.inputSchema).toMatchObject({ type: "object" });
    }
    expect(calculator.description).toContain("Call it for any calculation");
  });
});

describe("the tools", () => {
  it("calculator returns the value as text", async () => {
    expect(
      await calculator.run(calculator.input.parse({ expression: "2 + 3 * 4" })),
    ).toBe("14");
  });

  it("read_url refuses a private address", async () => {
    await expect(
      readUrl.run(readUrl.input.parse({ url: "http://127.0.0.1:3000/" })),
    ).rejects.toThrow("private or local address");
  });

  it("save_note stores the note and confirms it", async () => {
    await query("DELETE FROM notes");
    expect(
      await saveNoteTool.run(
        saveNoteTool.input.parse({ title: "Lunch", content: "Friday at noon" }),
      ),
    ).toBe('Saved the note "Lunch".');
    expect(await query("SELECT title, content FROM notes")).toEqual([
      { title: "Lunch", content: "Friday at noon" },
    ]);
  });

  it("web_search lists the results it gets from Brave", async () => {
    const fetch = (async () =>
      Response.json({
        web: {
          results: [
            { title: "A", url: "https://a.example", description: "first" },
          ],
        },
      })) as typeof globalThis.fetch;
    const search = webSearch("k", { fetch });
    expect(await search.run(search.input.parse({ query: "a" }))).toBe(
      "1. A\nhttps://a.example\nfirst",
    );
  });
});
