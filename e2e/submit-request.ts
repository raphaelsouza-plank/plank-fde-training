import { inject } from "vitest";

const BASE_URL = inject("baseUrl");
export const NEW_REQUEST_URL = `${BASE_URL}/requests/new`;

/**
 * Submits the form on the page at `url` as a browser without JavaScript would: the page
 * renders hidden fields that identify the Server Action, and they are posted with
 * `fields`, both with `headers` (`{ cookie: "" }` for no one signed in, e2e/setup.ts).
 */
export async function submitForm(
  url: string,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) {
  const html = await (await fetch(url, { headers })).text();
  const body = new FormData();
  for (const [, name, value = ""] of html.matchAll(
    /<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g,
  )) {
    body.set(name, value.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  }
  for (const [name, value] of Object.entries(fields)) body.set(name, value);

  return fetch(url, { method: "POST", body, headers, redirect: "manual" });
}

/** Submits the intake form, signed in as the test admin. */
export function submitRequest(fields: Record<string, string>) {
  return submitForm(NEW_REQUEST_URL, fields);
}
