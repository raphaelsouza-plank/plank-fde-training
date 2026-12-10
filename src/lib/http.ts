import "server-only";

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
  if (Number(request.headers.get("Content-Length") ?? 0) > max) return null;
  if (!request.body) return "";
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
  return new TextDecoder().decode(Buffer.concat(chunks));
}
