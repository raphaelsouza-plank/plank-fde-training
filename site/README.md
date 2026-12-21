# workbot-site

WorkBot's public website: one landing page, `src/app/page.tsx`, with the product in one
sentence and its three capabilities. It is a separate Next.js app (App Router,
TypeScript, Tailwind) and a pnpm workspace package, apart from the WorkBot app at the
repo root. `AGENTS.md` has the rules for working on it.

## Run it

Use pnpm, from the repo root, after `pnpm install`:

- `pnpm --filter workbot-site dev`: the dev server on http://localhost:3001
- `pnpm --filter workbot-site build`: the production build (CI runs it after the app's)
- `pnpm --filter workbot-site start`: serves that build on port 3001
- `pnpm check`: the root gate, which runs the site's lint and typecheck last

## Files

- `src/app/page.tsx`: the landing page
- `src/app/layout.tsx`: the page shell and its metadata
- `src/proxy.ts`: an empty proxy; keep it, or the build picks up the app's and fails
