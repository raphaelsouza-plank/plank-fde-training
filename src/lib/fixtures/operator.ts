import { asOperator } from "@/lib/tool";

/**
 * A test body run as an admin, as a terminal program runs (`asOperator()`), for code that
 * builds its own tools inside, such as the agent runners. It runs in a context of its
 * own, so the role never leaks into the next test:
 * `it("…", asAdmin(async () => { … }))`. A test that holds the tools binds them instead,
 * with `actingAs(role, tools)`.
 */
export function asAdmin<T>(body: () => Promise<T>): () => Promise<T> {
  return () =>
    new Promise<T>((resolve, reject) =>
      setImmediate(() => {
        asOperator();
        body().then(resolve, reject);
      }),
    );
}
