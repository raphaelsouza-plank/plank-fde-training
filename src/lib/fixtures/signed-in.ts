import { type Role, type User } from "@/lib/auth";

/**
 * Stands in for src/lib/require-user.ts in the tests of what a page or a Server Action
 * does once someone is signed in:
 * `vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"))`. The caller
 * is always an admin; src/lib/protected.test.ts checks the real refusals. A route test
 * mocks `@/lib/auth` with this module's `authorized` over the real one.
 */
export const SIGNED_IN: User = {
  id: "00000000-0000-4000-8000-0000000000ad",
  name: "Test admin",
  kind: "person",
  role: "admin",
};

export const currentUser = async (): Promise<User | null> => SIGNED_IN;

export const requireUser = async (_role: Role): Promise<User> => SIGNED_IN;

/** The same for a route: `authorized` always lets the admin through. */
export const authorized = async (
  _request: Request,
  _role: Role,
): Promise<User | Response> => SIGNED_IN;
