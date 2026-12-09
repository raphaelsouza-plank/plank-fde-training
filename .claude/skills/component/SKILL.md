---
name: component
description: Creates a shared WorkBot UI component from shadcn/ui primitives, with a colocated unit test, on its own feature branch. Use when the user asks to add or build a component for the app, such as a card, banner, badge, nav, dialog or form field.
---

# Create a component

**Major decisions: ask first.** Before any major or critical decision, stop, report it to
the user and ask, before development continues. For example: changing the data model, an
API contract or the acceptance criteria; adding a dependency, service, or authentication;
deleting data or files; rewriting history or force-pushing; anything hard to undo.

## Steps

**Called from /implement?** Then skip step 1: stay on the current branch (do not create
one; the branch may already hold the task's earlier commits), and end every commit
subject with the task's `(WB-N)`. Follow every other step as written.

1. **Branch.** If the working tree has uncommitted changes, stop and ask. Otherwise start
   from the latest main: `git fetch origin && git switch --no-track -c feature/<kebab-name> origin/main`.

2. **Read the pattern (required, every time).** Before writing anything, read
   `src/components/site-header.tsx` and `src/components/site-header.test.tsx`. The new
   component and its test must match them: file layout, named export and doc comment,
   styling approach, and how the test renders and asserts. If the component reads `config`,
   also read `src/components/site-footer.tsx` and `src/components/site-footer.test.tsx`.

3. **Primitives.** Check `src/components/ui/` for the shadcn primitives the component needs.
   Add missing ones with the CLI, `pnpm exec shadcn add <primitive>`, then run
   `pnpm exec prettier --write src/components/ui/<primitive>.tsx`: the CLI does not follow
   the repo's Prettier style, so `pnpm check` fails otherwise. Apart from that formatting,
   never hand-write or edit files in `src/components/ui/`.

4. **Component.** Write `src/components/<kebab-name>.tsx`:
   - A named PascalCase export (`export function StatusBanner`) with a one-line doc comment
     saying what it is and where it is used, or that it is not on a page yet.
   - A server component by default. Add `"use client"` only for state, effects, event
     handlers or browser APIs, and keep that client part as small as possible.
   - Compose the primitives and their variants, e.g. `buttonVariants` on a `next/link` for
     navigation, as the header does, rather than a client `Button`.
   - Style with Tailwind theme tokens (`text-muted-foreground`, `border-border`, `bg-card`),
     not hard-coded colours.
   - Import with the `@/` alias, and read settings only through `config` from `@/lib/config`.

5. **Test.** Write `src/components/<kebab-name>.test.tsx` next to the component. The
   `.test.tsx` suffix is what Vitest runs; any other name is silently skipped.
   - Render with `renderToStaticMarkup` from `react-dom/server` and assert on the HTML: text,
     link `href`s, accessible names (`aria-label`) and every prop or variant branch.
   - If the component reads `config`, mock `@/lib/config` with `vi.mock`, as
     `site-footer.test.tsx` does.
   - Never call a real API or need a real key; mock anything that would.
   - To check a variant, assert on the `data-variant="<name>"` attribute the primitive
     renders, not on class strings: `cn` merges and drops classes, so a variant's classes
     never appear verbatim.
   - To test several `config` values, make the mock changeable and reset it before each test:
     `const config = vi.hoisted(() => ({ environment: "preview" }));`,
     `vi.mock("@/lib/config", () => ({ config }));`, then set `config.environment` per test.
   - Interactive client behaviour cannot be tested by static rendering. Say so rather than
     claiming it is covered.

6. **Use it, if asked.** Only place the component on a page when the user asks. When you do,
   add or extend a test in `e2e/` that checks it on the production build.

7. **Verify.** Run `pnpm check && pnpm test:unit`. If the component is on a page, also run
   `pnpm build && pnpm test:e2e`. Fix failures before committing.

8. **Commit, but never push or open a pull request.** Use small, clear commits: added
   primitives, then the component with its test, then any page that uses it. This skill
   stops at local commits: do not run `git push`, `gh pr create` or anything else that
   publishes the branch. Finish by telling the user the branch name and that it is ready
   for them to push.
