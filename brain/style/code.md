# Code

The fewest concepts that meet the criteria, strict types where input enters, and a loud
failure on anything malformed. The rules below are the ones a reviewer checks; the
commands and file layout are in [AGENTS.md](../../AGENTS.md).

## Principles

- **Minimal.** No option, flag, layer or file for a case the ticket doesn't have. Merge,
  inline or delete until nothing more can go; `/simplify` runs on every ticket
  ([.claude/skills/implement/SKILL.md](../../.claude/skills/implement/SKILL.md)).
- **Typed at the edges.** Parse structured input into a strict type, a Zod schema, a
  discriminated union or an enum, where it enters: a route, a form, a Server Action, a
  model's reply, a database row ([src/lib/request-model.ts](../../src/lib/request-model.ts)
  is the pattern).
- **Fail loudly.** Reject malformed input with a clear error; never guess, patch it up or
  quietly drop it. A model reply that doesn't fit its schema is sent back or fails, never
  stored as is ([src/lib/extract.ts](../../src/lib/extract.ts)).
- **Guardrails at every boundary.** Each rule that must always hold is enforced where data
  enters, and a test tries to break it.

## Where things go

- **Routes stay thin;** logic lives in `src/lib/`, which renders nothing.
- **Server components by default.** `"use client"` only for state, effects, handlers or
  browser APIs, and that component kept small.
- **Only [src/lib/config.ts](../../src/lib/config.ts) reads `process.env`,** and nothing
  imports it into a client component.
- **Server code gets its model from `getProvider()` or `chatModel()`** ([D2](../architecture/decisions.md#d2-one-model-provider-anthropic)),
  never a provider's factory directly.
- **Import with `@/`,** except the modules `pnpm chat` and the other terminal programs
  load, which use relative `./x.ts` paths plain Node can resolve.

## Tests

- **Unit tests sit next to the code** as `*.test.ts(x)`; every criterion gets a test and
  every invariant a test that tries to break it.
- **No test reaches a real API or needs a key:** pass a fake `fetch` or a scripted model
  ([src/lib/providers.test.ts](../../src/lib/providers.test.ts)). Live calls, in
  `*.live.test.ts`, run only when asked and after the key owner agrees to the cost.
- **The database in a unit test is PGlite in memory,** loaded from one empty database the
  run saves first ([vitest.global-setup.ts](../../vitest.global-setup.ts)).
- **The gate before every commit:** `pnpm check && pnpm test:unit && pnpm build && pnpm
test:e2e`, the same four steps CI runs ([.github/workflows/check.yml](../../.github/workflows/check.yml)).
