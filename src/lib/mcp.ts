import "server-only";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

/**
 * A client for an MCP server someone else runs, such as GitHub's: connect, list its
 * tools, call one, close. A call returns the result's text parts joined, and throws the
 * server's own message when the result is an error, so a failed call never reads as an
 * answer. The SDK cuts a call off after a minute.
 */
export type Mcp = {
  tools: { name: string; description?: string }[];
  call(name: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
};

/** Connects over `transport` and lists the server's tools. */
export async function connectMcp(transport: Transport): Promise<Mcp> {
  const client = new Client({ name: "workbot", version: "1.0.0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    tools,
    async call(name, args) {
      const result = await client.callTool({ name, arguments: args });
      const parts = Array.isArray(result.content) ? result.content : [];
      const text = parts
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
      if (result.isError) throw new Error(`${name}: ${text || "failed"}`);
      return text;
    },
    close: () => client.close(),
  };
}

/** The transport to a remote server over Streamable HTTP, with a bearer token. */
export function remote(
  url: string,
  token: string,
  headers: Record<string, string> = {},
): Transport {
  return new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { ...headers, Authorization: `Bearer ${token}` } },
  });
}

/** Opens a connection, runs `fn` on it, and closes it even when `fn` throws. */
export async function withMcp<T>(
  connect: () => Promise<Mcp>,
  fn: (mcp: Mcp) => Promise<T>,
): Promise<T> {
  const mcp = await connect();
  try {
    return await fn(mcp);
  } finally {
    await mcp.close();
  }
}
