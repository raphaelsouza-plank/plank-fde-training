import { runAs } from "@/lib/tool";

/**
 * A test body run as an admin, as a terminal program runs (`asOperator()`), for code that
 * builds its own tools inside, such as the agent runners; the role ends with the body:
 * `it("…", asAdmin(async () => { … }))`. A test that holds the tools binds them instead,
 * with `actingAs(role, tools)`.
 */
export function asAdmin<T>(body: () => Promise<T>): () => Promise<T> {
  return () => runAs("admin", body);
}
