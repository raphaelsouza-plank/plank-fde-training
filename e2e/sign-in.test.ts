import { describe, expect, inject, it } from "vitest";

const BASE_URL = inject("baseUrl");
const ADMIN_KEY = inject("adminKey");
const VIEWER = { authorization: `Bearer ${inject("viewerKey")}` };
/** Not signed in: e2e/setup.ts leaves a request with a cookie header of its own alone. */
const NO_ONE = { cookie: "" };

/** Posts the /sign-in form as a browser without JavaScript would, with `key` and the page's own `next`. */
async function signIn(key: string, next: string) {
  const page = `${BASE_URL}/sign-in?next=${encodeURIComponent(next)}`;
  const html = await (await fetch(page, { headers: NO_ONE })).text();
  const body = new FormData();
  for (const [, name, value = ""] of html.matchAll(
    /<input type="hidden" name="([^"]+)"(?: value="([^"]*)")?/g,
  )) {
    body.set(name, value.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  }
  body.set("key", key);
  return fetch(page, {
    method: "POST",
    body,
    headers: NO_ONE,
    redirect: "manual",
  });
}

describe("signing in (production build)", () => {
  it("sends an employee page without a session to /sign-in, naming the page", async () => {
    const response = await fetch(`${BASE_URL}/requests?status=open`, {
      headers: NO_ONE,
      redirect: "manual",
    });
    expect(response.status).toBe(307);
    const to = new URL(response.headers.get("location")!, BASE_URL);
    expect(to.pathname).toBe("/sign-in");
    expect(to.searchParams.get("next")).toBe("/requests?status=open");
  });

  it("signs in with a key for 7 days and returns to the page, with the name in the header", async () => {
    const response = await signIn(ADMIN_KEY, "/requests?status=open");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/requests?status=open");
    const cookie =
      response.headers
        .getSetCookie()
        .find((value) => value.startsWith("workbot_session=")) ?? "";
    expect(cookie).toMatch(/^workbot_session=wbs_[\w-]{43};/);
    expect(cookie).toMatch(/HttpOnly/i);
    const expires = Date.parse(/Expires=([^;]+)/i.exec(cookie)![1]!);
    expect((expires - Date.now()) / 86_400_000).toBeGreaterThan(6.99);

    const page = await fetch(`${BASE_URL}/requests?status=open`, {
      headers: { cookie: cookie.split(";")[0]! },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("E2E Admin");
    expect(html).toContain(">Sign out<");
  });

  it.each([
    "/\\attacker.example",
    "//attacker.example",
    "https://attacker.example",
  ])("keeps a sign-in link to %s on this site", async (next) => {
    const response = await signIn(ADMIN_KEY, next);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
  });

  it("refuses a wrong key with a message and no cookie", async () => {
    const response = await signIn(`wbk_${"A".repeat(43)}`, "/requests");
    expect(response.headers.get("set-cookie") ?? "").not.toContain(
      "workbot_session",
    );
    expect(await response.text()).toContain("That key doesn");
  });
});

describe("a viewer (production build)", () => {
  it("sees the requests with no button to file one", async () => {
    const list = await (
      await fetch(`${BASE_URL}/requests`, { headers: VIEWER })
    ).text();
    expect(list).toContain(">Requests</h1>");
    expect(list).toContain("E2E Viewer");
    expect(list).not.toContain("New request");
    expect(list).not.toContain("Create the first request");

    const form = await (
      await fetch(`${BASE_URL}/requests/new`, { headers: VIEWER })
    ).text();
    expect(form).toContain("needs the employee role");
    expect(form).not.toMatch(/<form[^>]*>[\s\S]*name="title"/);
  });

  it("is refused the users page, and an action above viewer on the API", async () => {
    const users = await fetch(`${BASE_URL}/admin/users`, { headers: VIEWER });
    expect(await users.text()).not.toContain("Add and issue a key");

    const post = await fetch(`${BASE_URL}/api/requests`, {
      method: "POST",
      headers: { ...VIEWER, "content-type": "application/json" },
      body: JSON.stringify({ title: "Viewer write", team: "it" }),
    });
    expect(post.status).toBe(403);
    const anonymous = await fetch(`${BASE_URL}/api/requests`, {
      headers: NO_ONE,
    });
    expect(anonymous.status).toBe(401);
  });
});
