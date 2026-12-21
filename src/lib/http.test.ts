import { describe, expect, it, vi } from "vitest";

import { readBody } from "@/lib/http";

const ENDPOINT = "http://localhost/api/test";

/** A stream of the given chunks, one per pull, with spies on pull and cancel. */
function chunked(chunks: Uint8Array[]) {
  let index = 0;
  const pull = vi.fn((controller: ReadableStreamDefaultController) => {
    if (index < chunks.length) controller.enqueue(chunks[index++]);
    else controller.close();
  });
  const cancel = vi.fn();
  // highWaterMark 0: nothing is pulled until the body is read.
  const stream = new ReadableStream<Uint8Array>(
    { pull, cancel },
    { highWaterMark: 0 },
  );
  return { stream, pull, cancel };
}

function post(body: BodyInit | null, headers: Record<string, string> = {}) {
  return new Request(ENDPOINT, {
    method: "POST",
    body,
    headers,
    duplex: "half",
  } as RequestInit);
}

describe("readBody", () => {
  it("refuses a declared Content-Length over max without reading the body", async () => {
    const { stream, pull } = chunked([new Uint8Array(101)]);
    const request = post(stream, { "Content-Length": "101" });

    expect(await readBody(request, 100)).toBeNull();
    expect(pull).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
  });

  it("abandons a chunked body as soon as it passes max", async () => {
    const { stream, pull, cancel } = chunked([
      new Uint8Array(6).fill(97),
      new Uint8Array(6).fill(98),
      new Uint8Array(6).fill(99),
    ]);
    const request = post(stream);

    expect(await readBody(request, 10)).toBeNull();
    expect(cancel).toHaveBeenCalledTimes(1);
    // The third chunk is never pulled: it stops at the second, which passes max.
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("reads a body of exactly max bytes", async () => {
    const { stream } = chunked([
      new TextEncoder().encode("hello"),
      new TextEncoder().encode("world"),
    ]);

    expect(await readBody(post(stream), 10)).toBe("helloworld");
  });

  it("gives an empty string for a null body", async () => {
    expect(await readBody(post(null), 100)).toBe("");
  });

  it("decodes a UTF-8 character split across two chunks whole", async () => {
    const bytes = new TextEncoder().encode("café €"); // é and € are multibyte
    const split = bytes.indexOf(0xe2) + 1; // inside the 3-byte €
    const { stream } = chunked([bytes.slice(0, split), bytes.slice(split)]);

    expect(await readBody(post(stream), 100)).toBe("café €");
  });
});
