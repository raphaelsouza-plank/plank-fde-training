import { createHmac } from "node:crypto";

import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const SECRET = inject("webhookSecret");
const REPO = inject("webhookRepo");

/** Sends a delivery of `event` to the webhook, signed with `secret`. */
function deliver(body: string, secret: string | null, event = "issues") {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-GitHub-Event": event,
  };
  if (secret) {
    headers["X-Hub-Signature-256"] =
      `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  }
  return fetch(`${BASE_URL}/api/webhooks/github`, {
    method: "POST",
    headers,
    body,
  });
}

/** GitHub's issues event for issue `number` of `repo`. */
const issuesEvent = (action: string, number: number, title: string) =>
  JSON.stringify({
    action,
    issue: {
      number,
      title,
      body: "Sent by the e2e test",
      state: "open",
      updated_at: new Date().toISOString(),
      labels: [],
      assignees: [],
    },
    repository: { full_name: REPO },
  });

describe("GET /admin/tickets (production build)", () => {
  it("shows the copy, when it was pulled and the Sync now button", async () => {
    const response = await fetch(`${BASE_URL}/admin/tickets`);
    const html = await response.text();

    expect(response.status).toBe(200);
    expect(html).toContain("<title>Tickets · WorkBot</title>");
    expect(html).toContain(">Tickets</h1>");
    expect(html).toContain("Never pulled yet.");
    // WorkBot's own requests are tickets too, and other tests file some on this server.
    expect(html).toMatch(/No tickets in the copy\.|>Ticket<\/th>/);
    // A submit button, so a click runs the form's action.
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Sync now<\/button>/);
  });

  it("shows the Cache card with its reads, hit rate and median age", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/tickets`)).text();

    expect(html).toContain(">Cache</div>");
    expect(html).toContain(">Reads</dt>");
    expect(html).toContain(">Hit rate</dt>");
    expect(html).toContain(">Median age</dt>");
  });

  it("shows Reconcile now and the Freshness card with the size and both lags", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/tickets`)).text();

    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*>Reconcile now<\/button>/,
    );
    expect(html).toContain(">Freshness</div>");
    expect(html).toMatch(/>Tickets<\/dt>.*>Webhook lag<\/dt>.*>Pull lag<\/dt>/);
    expect(html).toContain("No reconciliation in the last day.");
  });

  it("shows an issue GitHub's webhook sends, and drops it when it is deleted", async () => {
    const title = `Webhook e2e issue ${Date.now()}`;
    const unsigned = await deliver(issuesEvent("opened", 9001, title), null);
    expect(unsigned.status).toBe(401);
    expect(
      await (await fetch(`${BASE_URL}/admin/tickets`)).text(),
    ).not.toContain(title);

    const opened = await deliver(issuesEvent("opened", 9001, title), SECRET);
    expect(opened.status).toBe(204);
    const shown = await (await fetch(`${BASE_URL}/admin/tickets`)).text();
    expect(shown).toContain(title);
    // Its lag is logged: the webhook's median is a number of seconds.
    expect(shown).toMatch(/Webhook lag<\/dt><dd[^>]*>\d+ s<\/dd>/);

    const deleted = await deliver(issuesEvent("deleted", 9001, title), SECRET);
    expect(deleted.status).toBe(204);
    expect(
      await (await fetch(`${BASE_URL}/admin/tickets`)).text(),
    ).not.toContain(title);
  });

  it("answers 400 to a signed delivery that breaks the contract", async () => {
    const response = await deliver(
      JSON.stringify({ action: "opened" }),
      SECRET,
    );
    expect(response.status).toBe(400);
  });

  it("is in the admin navigation", async () => {
    const html = await (await fetch(`${BASE_URL}/admin/tickets`)).text();
    const nav = html.match(/<nav aria-label="Admin">.*?<\/nav>/)?.[0] ?? "";

    expect(nav).toMatch(/href="\/admin\/tickets"/);
  });
});
