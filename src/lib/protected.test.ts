import { beforeAll, describe, expect, it, vi } from "vitest";

import { createUser, issueKey } from "./auth";
import { ROLES, type Role } from "./sign-in";
import { query } from "./db";
import { createRequest } from "./requests";

/**
 * Every protected route, Server Action and page refuses a caller without a key or a
 * session, and one below its role, before it reads or changes anything. The lists
 * below are checked against the files, so a new route, action or page fails here until
 * it is given its role.
 */

// The request's headers, which each call sets, and Next.js's interrupts as plain errors.
const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
}));

/** The routes anyone may call: the public chat, the health check, Inngest and GitHub's and Twilio's webhooks (each checks its own signature or budget). */
const PUBLIC_ROUTES = [
  "chat",
  "health",
  "inngest",
  "webhooks/github",
  "webhooks/twilio",
  "webhooks/twilio/status",
  "webhooks/slack",
];

const ROUTES: Record<string, Partial<Record<"GET" | "POST", Role>>> = {
  "admin/locations": { GET: "viewer", POST: "employee" },
  "admin/vendors": { GET: "viewer", POST: "employee" },
  documents: { POST: "employee" },
  generate: { POST: "viewer" },
  intake: { POST: "employee" },
  requests: { GET: "viewer", POST: "employee" },
  voice: { POST: "employee" },
};

/**
 * The Server Actions anyone may call: sign-in's, and the chat's link code, made only for
 * the person read on the server (src/app/chat/actions.test.ts).
 */
const PUBLIC_ACTIONS = ["sign-in", "chat"];

const ACTIONS: Record<string, Record<string, Role>> = {
  "admin/inbox": {
    uploadDocuments: "employee",
    review: "employee",
    runReminders: "employee",
  },
  "admin/locations": { addLocation: "employee" },
  "admin/prompts": { addPromptVersion: "admin", saveSplit: "admin" },
  "admin/sheets": { uploadSheet: "agent" },
  "admin/sheets/[id]": { askSheet: "viewer" },
  "admin/settings": {
    forgetMemory: "admin",
    forgetAllMemories: "admin",
    connectGithub: "viewer",
    disconnectGithub: "viewer",
    linkSlack: "employee",
  },
  "admin/tickets": { syncNow: "employee", reconcileNow: "employee" },
  "admin/users": {
    addUser: "admin",
    addKey: "admin",
    revoke: "admin",
    revokeGithub: "admin",
  },
  "admin/vendors": { addVendor: "employee" },
  "requests/[id]": {
    changeStatus: "employee",
    attachRecording: "employee",
    askAboutRecording: "viewer",
  },
  "requests/new": { submitRequest: "employee", submitDocument: "employee" },
};

/** The pages that need a session, and the role each needs to show at all. */
const PAGES: Record<string, Role> = {
  admin: "viewer",
  "admin/assistant": "viewer",
  "admin/channels": "employee",
  "admin/evals": "viewer",
  "admin/inbox": "viewer",
  "admin/locations": "viewer",
  "admin/prompts": "viewer",
  "admin/settings": "viewer",
  "admin/sheets": "viewer",
  "admin/sheets/[id]": "viewer",
  "admin/tickets": "viewer",
  "admin/traces": "viewer",
  "admin/users": "admin",
  "admin/vendors": "viewer",
  dashboards: "viewer",
  requests: "viewer",
  "requests/[id]": "viewer",
  "requests/new": "viewer",
  voice: "viewer",
};

// Each file, by its folder under src/app, loaded only when a test needs it.
type Loaders = Record<string, () => Promise<Record<string, unknown>>>;
const byFolder = (loaders: Loaders, file: string) =>
  Object.fromEntries(
    Object.entries(loaders).map(([path, load]) => [
      path.slice("../app/".length, -`/${file}`.length),
      load,
    ]),
  );
const routeFiles = byFolder(
  import.meta.glob("../app/api/**/route.ts"),
  "route.ts",
);
const actionFiles = byFolder(
  import.meta.glob("../app/**/actions.ts"),
  "actions.ts",
);
const pageFiles = byFolder(import.meta.glob("../app/**/page.tsx"), "page.tsx");

/** A key for every role. */
const keys = {} as Record<Role, string>;
beforeAll(async () => {
  for (const role of ROLES) {
    const user = await createUser({
      name: `Test ${role}`,
      kind: "person",
      role,
    });
    keys[role] = (await issueKey(user.id)).key;
  }
});

/** The role just below `role`, or null for the lowest. */
const below = (role: Role) => ROLES[ROLES.indexOf(role) - 1] ?? null;
const as = (role: Role | null) => {
  request.headers = new Headers(
    role ? { authorization: `Bearer ${keys[role]}` } : {},
  );
};

/** Every row in the work tables, to see that a refused call changed nothing. */
const snapshot = async () =>
  JSON.stringify(
    await Promise.all(
      [
        "requests",
        "documents",
        "inbox",
        "prompts",
        "memories",
        "vendors",
        "locations",
        "users",
        "keys",
        "recordings",
        "sheets",
      ].map((table) => query(`SELECT count(*)::int AS n FROM ${table}`)),
    ),
  );

describe("every protected route", () => {
  it("is listed with its role, and the rest are public", () => {
    const all = Object.keys(routeFiles).map((path) =>
      path.slice("api/".length),
    );
    expect(all.filter((path) => !PUBLIC_ROUTES.includes(path)).sort()).toEqual(
      Object.keys(ROUTES).sort(),
    );
  });

  it.each(Object.entries(ROUTES))(
    "%s answers 401 without a caller and 403 below its role",
    async (path, methods) => {
      const route = (await routeFiles[`api/${path}`]!()) as Record<
        string,
        (request: Request) => Promise<Response>
      >;
      const before = await snapshot();
      for (const [method, role] of Object.entries(methods)) {
        const call = (key: string | null) =>
          route[method]!(
            new Request(`http://localhost/api/${path}`, {
              method,
              headers: {
                "content-type": "application/json",
                ...(key ? { authorization: `Bearer ${key}` } : {}),
              },
              body: method === "POST" ? JSON.stringify({}) : undefined,
            }),
          );
        expect((await call(null)).status, `${method} without a key`).toBe(401);
        expect(
          (await call("wbk_not-a-key")).status,
          `${method} with a bad key`,
        ).toBe(401);
        const lower = below(role!);
        if (lower)
          expect(
            (await call(keys[lower])).status,
            `${method} as ${lower}`,
          ).toBe(403);
      }
      expect(await snapshot()).toBe(before);
    },
  );
});

describe("every Server Action", () => {
  it("is listed with its role", () => {
    const files = Object.keys(actionFiles).filter(
      (path) => !PUBLIC_ACTIONS.includes(path),
    );
    expect(files.sort()).toEqual(Object.keys(ACTIONS).sort());
  });

  it.each(Object.entries(ACTIONS))(
    "in %s sends no caller to sign in, and refuses one below its role",
    async (path, actions) => {
      const exported = (await actionFiles[path]!()) as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      expect(
        Object.keys(exported)
          .filter((name) => typeof exported[name] === "function")
          .sort(),
      ).toEqual(Object.keys(actions).sort());
      const before = await snapshot();
      const form = new FormData();
      form.set("name", "Intruder");
      form.set("role", "admin");
      form.set("kind", "person");
      for (const [name, role] of Object.entries(actions)) {
        const call = () => exported[name]!(crypto.randomUUID(), form, form);
        as(null);
        await expect(call(), `${name} without a caller`).rejects.toThrow(
          "redirect /sign-in",
        );
        const lower = below(role);
        if (lower) {
          as(lower);
          await expect(call(), `${name} as ${lower}`).rejects.toThrow(
            "forbidden",
          );
        }
      }
      expect(await snapshot()).toBe(before);
    },
  );
});

describe("every signed-in page", () => {
  it("is listed with its role", () => {
    const pages = Object.keys(pageFiles).filter((path) =>
      /^(admin|requests|dashboards|voice)(\/|$)/.test(path),
    );
    expect(pages.sort()).toEqual(Object.keys(PAGES).sort());
  });

  it.each(Object.entries(PAGES))(
    "%s sends no caller to sign in, and refuses one below its role",
    async (path, role) => {
      const Page = (await pageFiles[path]!()).default as (
        props: unknown,
      ) => Promise<unknown>;
      const props = {
        params: Promise.resolve({ id: crypto.randomUUID() }),
        searchParams: Promise.resolve({}),
      };
      as(null);
      await expect(Page(props)).rejects.toThrow("redirect /sign-in");
      const lower = below(role);
      if (lower) {
        as(lower);
        await expect(Page(props)).rejects.toThrow("forbidden");
      }
    },
  );
  // Metadata renders apart from the page, so it checks for itself: a caller the proxy
  // lets through with a junk cookie or a prefetch must not read a title off it.
  it.each(Object.keys(PAGES))(
    "%s builds its metadata from nothing without a caller",
    async (path) => {
      const { generateMetadata } = (await pageFiles[path]!()) as {
        generateMetadata?: (props: unknown) => Promise<unknown>;
      };
      if (!generateMetadata) return;
      const secret = await createRequest({
        title: "Secret merger plan",
        team: "finance",
      });
      const props = { params: Promise.resolve({ id: secret.id }) };
      for (const header of [
        {},
        { authorization: "Bearer wbk_junk" },
      ] as HeadersInit[]) {
        request.headers = new Headers(header);
        const metadata = JSON.stringify(await generateMetadata(props));
        expect(metadata).not.toContain("Secret merger plan");
        expect(metadata).not.toContain("finance");
      }
    },
  );
});
