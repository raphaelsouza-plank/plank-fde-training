---
name: api-route
description: Creates a WorkBot API route at src/app/api/<name>/ with Zod request and response schemas, one handler per HTTP method that answers 400 with the validation issues on bad input, and a test per method plus an invalid-input test, on its own feature branch. Use when the user asks to add an API route or endpoint, or runs /api-route <name> [methods].
argument-hint: <name> [methods]
---

# Create an API route

Arguments: `$ARGUMENTS`

- `<name>`: the route name in kebab-case, e.g. `workflows`. The route is served at `/api/<name>`.
- `[methods]`: the HTTP methods to export, e.g. `GET POST`. Default to `GET` when none are
  given. Allowed: `GET`, `POST`, `PUT`, `PATCH`, `DELETE`.

If the name is missing, or a method is not in the allowed list, stop and ask. If what each
method should accept or return is not clear from the request, ask before writing schemas
rather than inventing a domain.

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

## Steps

**Called from /implement?** Then skip step 1: stay on the current branch (do not create
one; the branch may already hold the task's earlier commits), and end every commit
subject with the task's `(WB-N)`. Follow every other step as written.

1. **Branch.** If the working tree has uncommitted changes, stop and ask. If
   `src/app/api/<name>/` already exists, stop and ask. Otherwise start from the latest main:
   `git fetch origin && git switch --no-track -c feature/api-<name> origin/main`.

2. **Read the pattern (required, every time).** Before writing anything, read
   `src/app/api/health/route.ts` and `src/app/api/health/route.test.ts`. The new route and
   its test must match them: doc comment on each handler, `Response.json` with
   `Cache-Control: no-store` on every response, settings only through `config` from
   `@/lib/config`, and how the test mocks modules and calls the handler directly. (The
   health `GET` takes no argument because it reads no input; yours take
   `(request: Request)`, as step 4 says.)

3. **Zod.** If `zod` is not in `package.json` dependencies, run `pnpm add zod` and commit
   that on its own. Import it as `import { z } from "zod";`.

4. **Write the three files** in `src/app/api/<name>/`:

   **`types.ts`**: the schemas, and nothing else.
   - For each method, a request schema and a response schema, named
     `<Method>RequestSchema` and `<Method>ResponseSchema` (e.g. `PostRequestSchema`), plus
     their types with `z.infer` (`export type PostRequest = z.infer<typeof PostRequestSchema>;`).
   - `GET` and `DELETE` validate query parameters. They arrive as strings, so use
     `z.coerce` for numbers and booleans. `POST`, `PUT` and `PATCH` validate the JSON body.
   - An `ErrorResponseSchema` for the 400 body:
     `{ error: string, issues: { code: string, message: string, path: (string | number)[] }[] }`,
     with `z.looseObject` for each issue so the extra fields Zod adds still parse.

   **`route.ts`**: one exported async function per method, named exactly `GET`, `POST`
   and so on, each taking `(request: Request)`.
   - Parse input with `safeParse`, never `parse`. On failure answer
     `Response.json({ error: "Invalid request", issues: result.error.issues }, { status: 400, headers })`,
     with the same `{ "Cache-Control": "no-store" }` headers as every other response.
   - Zod 4 types `issue.path` as `PropertyKey[]`, so `tsc` rejects passing issues where
     `ErrorResponse["issues"]` is expected. Type the 400 helper's parameter as
     `{ code: string; message: string; path: PropertyKey[] }[]` instead.
   - For JSON bodies, wrap `await request.json()` in `try`/`catch` and answer the same 400
     with an issue saying the body is not valid JSON, so malformed JSON never becomes a 500.
   - Read query parameters with `Object.fromEntries(new URL(request.url).searchParams)`.
   - Type each success body with `satisfies <Method>Response` so the compiler checks it
     against the schema.
   - A `GET` that reads no request data would be prerendered at build time. Call
     `await connection()` first, as the health route does, whenever the answer must be
     computed per request.

   **`route.test.ts`**: Vitest, next to the route. The `.test.ts` suffix is what Vitest
   runs; any other name is silently skipped.
   - One test per exported method. Build a `new Request("http://localhost/api/<name>…")`
     with the method, query string or JSON body, call the handler, and assert the status.
     Then check the body with `<Method>ResponseSchema.parse(await response.json())` plus the
     specific values expected.
   - At least one test with invalid input to a method that takes input: assert status 400,
     that `ErrorResponseSchema` parses the body, and that `issues` names the bad field in its
     `path`.
   - Mock `next/server`'s `connection` and `@/lib/config` with `vi.mock` when the route uses
     them, as the health test does.
   - Never call a real API or need a real key: pass a fake `fetch` to anything that calls
     Anthropic or another paid API, as `src/lib/providers.test.ts` does.

5. **Verify.** Run `pnpm format` first, since generated files often fail the format check.
   Then run `pnpm check && pnpm test:unit`, then `pnpm build` to confirm the route compiles
   in Next.js and is listed as dynamic (`ƒ /api/<name>`). Fix failures before committing.

6. **Commit, but never push or open a pull request.** Use small, clear commits: adding Zod
   (if needed), then the route with its schemas and test. This skill stops at local
   commits: do not run `git push`, `gh pr create` or anything else that publishes the
   branch. Finish by telling the user the branch name, the route's methods and status
   codes, and that it is ready for them to push.
