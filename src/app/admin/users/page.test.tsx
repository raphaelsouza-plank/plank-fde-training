import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createUser } from "@/lib/auth";
import { query } from "@/lib/db";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

const { default: UsersPage } = await import("./page");

beforeEach(async () => {
  await query("DELETE FROM users");
});

describe("/admin/users", () => {
  it("shows since when a person's GitHub token is connected, with a revoke, and never the token", async () => {
    const [ana] = await Promise.all([
      createUser({ name: "Ana", kind: "person", role: "employee" }),
      createUser({ name: "Bo", kind: "person", role: "viewer" }),
    ]);
    await query(
      `INSERT INTO credentials (id, user_id, service, fingerprint, sealed, created_at)
       VALUES ($1, $2, 'github', '0123456789abcdef', 'c2VhbGVk', '2026-12-29T09:30:00Z')`,
      [crypto.randomUUID(), ana.id],
    );
    const html = renderToStaticMarkup(await UsersPage());
    expect(html.match(/GitHub token connected 2026-12-29 09:30/g)).toHaveLength(
      1,
    );
    expect(html.match(/Revoke token/g)).toHaveLength(1);
    expect(html).not.toContain("c2VhbGVk");
  });
});
