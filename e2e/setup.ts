import { inject } from "vitest";

/**
 * Every e2e request to the test server is signed in as the test admin (its key as a
 * bearer, which pages and routes both take), unless it sends a `cookie` or an
 * `authorization` header of its own: `{ cookie: "" }` is a visitor who isn't signed in,
 * `{ authorization: "Bearer <viewerKey>" }` a viewer.
 */
const BASE_URL = inject("baseUrl");
const ADMIN = `Bearer ${inject("adminKey")}`;
const send = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const request = new Request(input, init);
  if (
    request.url.startsWith(BASE_URL) &&
    !request.headers.has("authorization") &&
    !request.headers.has("cookie")
  ) {
    request.headers.set("authorization", ADMIN);
  }
  return send(request);
};
