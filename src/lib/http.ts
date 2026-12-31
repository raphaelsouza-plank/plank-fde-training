import "server-only";

import { timingSafeEqual } from "node:crypto";

/**
 * Whether `given` is `expected`, compared in constant time once their lengths match,
 * as a signature check needs: a mismatch takes as long wherever it is.
 */
export function safeEqual(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The request body as text, or null when it is over `max` bytes. A declared
 * Content-Length over `max` is refused before reading; otherwise the body is read as a
 * stream and abandoned as soon as it passes `max`, so a body without a length (chunked)
 * is never buffered whole.
 */
export async function readBody(
  request: Request,
  max: number,
): Promise<string | null> {
  const bytes = await readBytes(request, max);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

/** The request body as bytes, as `readBody` reads it: null when it is over `max` bytes. */
export async function readBytes(
  request: Request,
  max: number,
): Promise<Buffer | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > max) return null;
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
