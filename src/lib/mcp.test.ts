import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { connectMcp, remote, withMcp } from "./mcp";

/** A server of 2 tools, one that echoes and one that fails, over a linked pair. */
async function twoTools() {
  const server = new McpServer({ name: "two-tools", version: "1.0.0" });
  server.registerTool(
    "echo",
    { inputSchema: { text: z.string() } },
    async ({ text }) => ({
      content: [
        { type: "text", text },
        { type: "text", text: "again" },
      ],
    }),
  );
  server.registerTool("fail", { inputSchema: {} }, async () => ({
    content: [{ type: "text", text: "the server said no" }],
    isError: true,
  }));
  const [client, side] = InMemoryTransport.createLinkedPair();
  await server.connect(side);
  return connectMcp(client);
}

describe("connectMcp", () => {
  it("lists the server's tools and joins a result's text parts", async () => {
    const mcp = await twoTools();
    expect(mcp.tools.map((tool) => tool.name)).toEqual(["echo", "fail"]);
    expect(await mcp.call("echo", { text: "hello" })).toBe("hello\nagain");
    await mcp.close();
  });

  it("throws the server's own message when a result is an error", async () => {
    const mcp = await twoTools();
    await expect(mcp.call("fail", {})).rejects.toThrow(
      "fail: the server said no",
    );
    await mcp.close();
  });
});

describe("withMcp", () => {
  it("closes the connection even when the work throws", async () => {
    let closed = false;
    const connect = async () => {
      const mcp = await twoTools();
      return { ...mcp, close: async () => ((closed = true), mcp.close()) };
    };
    await expect(
      withMcp(connect, (mcp) => mcp.call("fail", {})),
    ).rejects.toThrow("the server said no");
    expect(closed).toBe(true);
  });
});

describe("remote", () => {
  it("sends the token as a bearer header beside the given headers", async () => {
    const seen: Headers[] = [];
    const transport = remote("https://mcp.example/", "secret-token", {
      "X-MCP-Toolsets": "issues",
    });
    // The transport sends through fetch; read its headers off one request.
    const original = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      seen.push(new Headers(init?.headers));
      return new Response(null, { status: 401 });
    };
    try {
      await transport.start();
      await transport
        .send({ jsonrpc: "2.0", id: 1, method: "ping" })
        .catch(() => {});
    } finally {
      globalThis.fetch = original;
      await transport.close();
    }
    expect(seen[0].get("authorization")).toBe("Bearer secret-token");
    expect(seen[0].get("x-mcp-toolsets")).toBe("issues");
  });
});
