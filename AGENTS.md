# WorkBot

An enterprise workflow platform, built over Plank's AI FDE course. It is a Next.js
(App Router) app with TypeScript, Tailwind CSS and shadcn/ui.

## Commands

Use npm, not pnpm or yarn: `package-lock.json` is the only lockfile.

- `npm run dev`: start the dev server
- `npm run build`: production build
- `npm run lint`: ESLint
- `npm run format`: format all files with Prettier (`format:check` only checks)
- `npm run typecheck`: generate Next.js route types, then `tsc --noEmit`
- `npm test`: every test (`vitest run`): unit and e2e. Run `npm run build` first, since e2e tests use the production build
- `npm run test:unit`: unit tests only (Vitest), colocated as `*.test.ts` next to the code; fast, no build needed
- `npm run test:e2e`: end-to-end tests in `e2e/` against the production build (run `npm run build` first)
- `npm run icons`: regenerate `src/app/favicon.ico` from `src/app/icon.svg` after changing the SVG
- `npm run check`: the fast gate: lint, format check, typecheck and unit tests, no build.

Before every commit run `npm run check && npm run build && npm test`. CI runs the same three
steps in that order.

## Where files go

- `src/app/`: routes only (`page.tsx`, `layout.tsx`, `route.ts`), plus files used by a single route
- `src/components/ui/`: shadcn/ui primitives; add them with the shadcn CLI, don't hand-write them
- `src/components/`: shared app components
- `src/lib/`: shared logic and utilities that render nothing
- `src/lib/config.ts`: the only module that reads `process.env`
- `public/`: static files served as-is

Import with the `@/` alias (`@/lib/utils`), not long relative paths.

## Conventions

- **Server components by default.** A server component renders on the server and sends no
  JavaScript to the browser. Add `"use client"` only when a component needs state, effects,
  event handlers or browser APIs, and keep that client component as small as possible.
- **Page metadata.** Every page exports `metadata = pageMetadata({ title, description, path })`
  from `@/lib/metadata`. It sets the canonical link and the Open Graph and Twitter tags,
  including the share image, which Next.js would not attach to pages outside `src/app/`.
- **Environment variables.** Only `src/lib/config.ts` reads `process.env`. It validates each
  variable and exports typed values; everything else imports `config` from `@/lib/config`. Never import it
  into a client component, because secrets must stay on the server.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
