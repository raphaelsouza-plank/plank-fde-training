import { afterEach, describe, expect, it, vi } from "vitest";

import { API_TENANT } from "@/lib/tracing";

import {
  isVisitorId,
  newVisitorId,
  VISITOR_COOKIE,
  visitorId,
  visitorTenant,
} from "./visitor";

// The request's cookies, set per test.
const jar = vi.hoisted(() => ({ cookies: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.cookies.has(name)
        ? { name, value: jar.cookies.get(name)! }
        : undefined,
  }),
}));

afterEach(() => {
  jar.cookies.clear();
});

describe("visitorId", () => {
  it("returns the cookie's id", async () => {
    const id = newVisitorId();
    jar.cookies.set(VISITOR_COOKIE, id);
    expect(await visitorId()).toBe(id);
  });

  it("returns undefined for a request without the cookie, such as an API call", async () => {
    expect(await visitorId()).toBeUndefined();
  });

  it("never stands in a shared id: a cookie WorkBot didn't make reads as no id", async () => {
    for (const value of ["anonymous", "", "1234", `${newVisitorId()}x`]) {
      jar.cookies.set(VISITOR_COOKIE, value);
      expect(await visitorId()).toBeUndefined();
    }
  });
});

describe("newVisitorId", () => {
  it("makes a different random id each time, which isVisitorId accepts", () => {
    const ids = new Set(Array.from({ length: 50 }, newVisitorId));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(isVisitorId(id)).toBe(true);
  });
});

describe("visitorTenant", () => {
  it("is the visitor's id, or api without one: the shared tenant the cache keeps nothing for", async () => {
    expect(await visitorTenant()).toBe(API_TENANT);
    const id = newVisitorId();
    jar.cookies.set(VISITOR_COOKIE, id);
    expect(await visitorTenant()).toBe(id);
  });
});
