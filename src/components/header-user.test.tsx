import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/sign-in/actions", () => ({ signOut: async () => {} }));
vi.mock("@/lib/require-user", () => ({ currentUser: async () => null }));

const { HeaderUserView } = await import("./header-user");

describe("HeaderUserView", () => {
  it("shows the signed-in user's name and role, with a sign-out button", () => {
    const html = renderToStaticMarkup(
      <HeaderUserView
        user={{
          id: crypto.randomUUID(),
          name: "Ana Lima",
          kind: "person",
          role: "employee",
        }}
      />,
    );
    expect(html).toContain("Ana Lima");
    expect(html).toContain("(employee)");
    expect(html).toContain("Sign out");
  });

  it("links to /sign-in when no one is signed in", () => {
    const html = renderToStaticMarkup(<HeaderUserView user={null} />);
    expect(html).toMatch(/href="\/sign-in"[^>]*>Sign in</);
  });
});
