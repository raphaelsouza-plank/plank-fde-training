import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const ACCESS_KEY = inject("accessKey");

/** Stores a request through the API and returns its detail page URL. */
async function createRequest() {
  const response = await fetch(`${BASE_URL}/api/requests`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${ACCESS_KEY}`,
    },
    body: JSON.stringify({ title: "Status check", team: "operations" }),
  });
  const { request } = (await response.json()) as { request: { id: string } };
  return `${BASE_URL}/requests/${request.id}`;
}

/** The button labels on the page, in order (React splits "Move to" and the label). */
function statusButtons(html: string) {
  return [
    ...html.matchAll(/<button[^>]*>Move to <!-- -->([^<]+)<\/button>/g),
  ].map(([, label]) => label);
}

/**
 * Clicks a status button as a browser without JavaScript would: posts the hidden
 * fields of the form around that button, which identify the bound Server Action.
 */
async function clickStatusButton(url: string, label: string) {
  const html = await (await fetch(url)).text();
  const form = [...html.matchAll(/<form[^>]*>(.*?)<\/form>/g)].find(
    ([, inner]) => inner?.includes(`Move to <!-- -->${label}</button>`),
  )?.[1];
  if (!form) throw new Error(`No "${label}" button on ${url}`);

  const body = new FormData();
  for (const [, name, value = ""] of form.matchAll(
    /<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g,
  )) {
    body.set(name, value.replaceAll("&quot;", '"'));
  }
  return fetch(url, { method: "POST", body, redirect: "manual" });
}

describe("changing a request's status (production build)", () => {
  it("shows a button for each other status", async () => {
    const html = await (await fetch(await createRequest())).text();

    expect(html).toMatch(/data-slot="badge" data-variant="default"[^>]*>Open</);
    expect(statusButtons(html)).toEqual(["In progress", "Done"]);
  });

  it("updates the status when a button is pressed", async () => {
    const url = await createRequest();

    const response = await clickStatusButton(url, "Done");
    expect(response.ok).toBe(true);

    const html = await (await fetch(url)).text();
    expect(html).toMatch(/data-slot="badge" data-variant="outline"[^>]*>Done</);
    expect(statusButtons(html)).toEqual(["Open", "In progress"]);
  });

  it("can move the request through every status", async () => {
    const url = await createRequest();

    await clickStatusButton(url, "In progress");
    let html = await (await fetch(url)).text();
    expect(html).toMatch(
      /data-slot="badge" data-variant="secondary"[^>]*>In progress</,
    );

    await clickStatusButton(url, "Open");
    html = await (await fetch(url)).text();
    expect(html).toMatch(/data-slot="badge" data-variant="default"[^>]*>Open</);
    expect(statusButtons(html)).toEqual(["In progress", "Done"]);
  });
});
