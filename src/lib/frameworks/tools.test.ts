import { afterEach, describe, expect, it, vi } from "vitest";

import { runTool } from "../providers";
import { actingAs } from "../tool";
import {
  addressOf,
  documentAt,
  NO_DOCUMENT,
  Notebook,
  researchTools,
} from "./tools";

// No embedder, as with no key: search goes by words, and the first search builds the index.
const setup = () => {
  const notebook = new Notebook();
  const tools = actingAs("viewer", researchTools(notebook, null));
  const named = (name: string) => tools.find((entry) => entry.name === name)!;
  return { notebook, tools, named };
};

afterEach(() => vi.unstubAllGlobals());

describe("researchTools", () => {
  it("are search, read_url, save_finding and write_report, each with its JSON Schema", () => {
    const { tools } = setup();
    expect(tools.map((entry) => entry.name)).toEqual([
      "search",
      "read_url",
      "save_finding",
      "write_report",
    ]);
    for (const entry of tools) {
      expect(entry.inputSchema).toMatchObject({ type: "object" });
    }
  });

  it("with no key, search finds a document and gives an address read_url reads, titled", async () => {
    const { named } = setup();
    const found = await named("search").run({
      query: "learning budget carry over",
    });
    expect(found).toContain("Learning Budget");

    const address = found.match(/knowledge:\/\/[a-z]+\/[a-z0-9-]+/)?.[0];
    expect(address).toBe("knowledge://people/learning-budget");

    const document = await named("read_url").run({ url: address! });
    expect(document).toMatch(/^# Learning Budget\n\n/);
    expect(document).toContain("Unused budget does not carry over.");
  });

  it("says so when search matches nothing", async () => {
    const { named } = setup();
    expect(await named("search").run({ query: "zzqx" })).toBe(
      "Nothing matched. Try other words.",
    );
  });

  it("puts a finding and the report in the notebook", async () => {
    const { notebook, named } = setup();
    expect(
      await named("save_finding").run({
        text: "The learning budget is $1,000 a year.",
        source: "Learning Budget",
      }),
    ).toBe("Saved finding 1.");
    expect(
      await named("write_report").run({ report: "It is $1,000 a year." }),
    ).toBe("Report saved.");

    expect(notebook.findings).toEqual([
      {
        text: "The learning budget is $1,000 a year.",
        source: "Learning Budget",
      },
    ]);
    expect(notebook.report).toBe("It is $1,000 a year.");
  });

  it("rejects an empty finding or report, leaving the notebook as it was", async () => {
    const { notebook, tools } = setup();
    const empty = await runTool(tools, "save_finding", {
      text: " ",
      source: "Learning Budget",
    });
    const noReport = await runTool(tools, "write_report", { report: "" });

    expect(empty.isError).toBe(true);
    expect(noReport.isError).toBe(true);
    expect(notebook).toEqual(new Notebook());
  });
});

describe("read_url", () => {
  it.each([
    "https://example.com/policies/refunds",
    "policies/refunds",
    "knowledge://policies/no-such-policy",
    "knowledge://secrets/refunds",
    "knowledge://policies/../it/office-wi-fi",
    "knowledge://policies/refunds#Who can approve",
    "knowledge://policies/refunds.md",
    "file:///etc/passwd",
  ])(
    "reads only knowledge:// addresses of documents that exist, never the network: %s",
    async (url) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const call = await runTool(setup().tools, "read_url", { url });

      expect(call).toMatchObject({
        isError: true,
        result: `read_url failed: ${NO_DOCUMENT}`,
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it("never repeats the address it rejected", async () => {
    const call = await runTool(setup().tools, "read_url", {
      url: "knowledge://policies/a-secret-plan",
    });
    expect(call.isError).toBe(true);
    expect(call.result).not.toContain("a-secret-plan");
  });
});

describe("addresses", () => {
  it("are knowledge://section/slug, and lead back to their document", () => {
    const document = documentAt("knowledge://policies/refunds")!;
    expect(document.title).toBe("Refunds");
    expect(addressOf("policies/refunds")).toBe("knowledge://policies/refunds");
    expect(documentAt("policies/refunds")).toBeNull();
  });
});
