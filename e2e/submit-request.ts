import { inject } from "vitest";

const BASE_URL = inject("baseUrl");
export const NEW_REQUEST_URL = `${BASE_URL}/requests/new`;

/**
 * Submits the intake form as a browser without JavaScript would: the page renders
 * hidden fields that identify the Server Action, and they are posted with the fields.
 */
export async function submitRequest(fields: Record<string, string>) {
  const html = await (await fetch(NEW_REQUEST_URL)).text();
  const body = new FormData();
  for (const [, name, value = ""] of html.matchAll(
    /<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g,
  )) {
    body.set(name, value.replaceAll("&quot;", '"'));
  }
  for (const [name, value] of Object.entries(fields)) body.set(name, value);

  return fetch(NEW_REQUEST_URL, { method: "POST", body, redirect: "manual" });
}
