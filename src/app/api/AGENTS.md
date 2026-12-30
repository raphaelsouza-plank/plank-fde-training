# API routes

## A route is a folder

Each route is a folder under `src/app/api/`, served at `/api/<folder>`, holding three files:

- `route.ts`: the handlers, one exported async function per HTTP method (`GET`, `POST`, …)
- `types.ts`: the Zod schemas, and nothing else: a `<Method>RequestSchema` and
  `<Method>ResponseSchema` per method, plus `ErrorResponseSchema`, with their `z.infer` types
- `route.test.ts`: Vitest tests that call the handlers directly

`/api-route <name> [methods]` scaffolds all three. (`health` has no `types.ts`: it reads no
input and predates this layout.)

**The exception: `inngest/`.** `src/app/api/inngest/route.ts` is Inngest's own serve
handler, `export const { GET, POST, PUT } = serve({ client, functions })`, the one route
this repository doesn't write itself: no `types.ts`, and its requests and answers are
Inngest's protocol (GET lists the functions, PUT registers them, POST runs a step). Its
test checks only that GET answers 200 with the right `function_count`.

## The schemas are the contract

`types.ts` is what callers can rely on. Validate every input with its request schema
(`safeParse`, never `parse`); type every success body with `satisfies <Method>Response`; and
in tests, parse every response body through its response schema. To change what a route
accepts or returns, change the schema first and let the compiler and tests show what broke.
Reuse the model's schemas from `src/lib` (e.g. `PostRequestSchema = NewRequestSchema`)
rather than redefining fields.

## Status codes

| Code | When                                                                                                        |
| ---- | ----------------------------------------------------------------------------------------------------------- |
| 200  | A successful read (`GET`)                                                                                   |
| 201  | A resource was created (`POST`); the body is the created resource                                           |
| 204  | A webhook delivery was taken, applied or ignored (`webhooks/github`); no body                               |
| 400  | Invalid input or a body that is not JSON: `{ error, issues }` from `ErrorResponseSchema`                    |
| 401  | A missing or wrong key, or a webhook delivery whose signature doesn't match or can't be checked (over 1 MB) |
| 403  | A signed-in caller below the route's role (`authorized`, `src/lib/auth.ts`)                                 |
| 404  | The route exists but the resource it names does not                                                         |
| 405  | A method the route does not export; Next.js answers this itself                                             |
| 502  | A model's answer can't be used, e.g. intake's triage isn't a valid request; nothing kept                    |
| 503  | Something the route depends on, such as a database, is unreachable                                          |

Never let a 500 happen on purpose: bad input is a 400, a missing resource a 404. Every
response, errors included, sends `Cache-Control: no-store`.

## Handlers hold no logic

A handler only parses the input, calls `src/lib`, and turns the result into a response.
Rules, storage and queries live in `src/lib` (requests in `@/lib/requests`), where pages
and Server Actions use the same code. Settings come only through `config` from
`@/lib/config`. If a handler needs more than a few lines between parsing and responding,
that code belongs in `src/lib`, with its own tests there.
