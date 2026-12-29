import { describe, expect, it } from "vitest";

import { isSignedInPage, safeNext } from "./sign-in";

describe("safeNext", () => {
  it("keeps a path on this site", () => {
    expect(safeNext("/requests?status=open#top")).toBe(
      "/requests?status=open#top",
    );
    expect(safeNext("/admin")).toBe("/admin");
  });

  it("sends anything that leaves the site home", () => {
    for (const next of [
      "/\\attacker.example",
      "//attacker.example",
      "///attacker.example",
      "https://attacker.example",
      "/.//attacker.example",
      "/..//attacker.example",
      "/a/..//attacker.example",
      "/./\\attacker.example",
      "/%2e//attacker.example",
      "http:attacker.example",
      "javascript:alert(1)",
      "\\\\attacker.example",
      " /admin",
      "",
      undefined,
      ["/admin"],
    ]) {
      expect(safeNext(next), String(next)).toBe("/");
    }
  });
});

describe("isSignedInPage", () => {
  it("names the staff pages, and only them", () => {
    for (const path of [
      "/requests",
      "/requests/new",
      "/requests/abc",
      "/dashboards",
      "/voice",
      "/admin",
      "/admin/users",
    ]) {
      expect(isSignedInPage(path), path).toBe(true);
    }
    for (const path of [
      "/",
      "/chat",
      "/policies",
      "/policies/refunds",
      "/sign-in",
      "/requestsx",
      "/administrator",
    ]) {
      expect(isSignedInPage(path), path).toBe(false);
    }
  });
});
