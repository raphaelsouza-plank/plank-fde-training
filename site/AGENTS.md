# workbot-site

## What it is

WorkBot's public website: the page people read to learn what WorkBot is and what it does.
Today that is one landing page, `src/app/page.tsx`, with the product in one sentence and
its three capabilities.

- A separate Next.js app (App Router, TypeScript, Tailwind) and a pnpm workspace package,
  served on port 3001. From the repo root, run its scripts with
  `pnpm --filter workbot-site <script>`; the root `pnpm check` runs its lint and typecheck.
- Static pages only: server components, prerendered at build time, no client JavaScript
  unless a page truly needs it.
- Its claims must match the app. The product sentence is the app's `SITE_DESCRIPTION`
  (`src/lib/metadata.ts` at the root) with WorkBot as the name: the app writes its
  served customer's assistant there, and each capability describes something the app
  does today, never a planned feature.

## What it is not

- **Not the WorkBot app.** The app lives at the repo root (requests, the admin pages,
  policies, the API). Product features go there, not here.
- **No product data or logic.** No API routes, forms, Server Actions, database access,
  sign-in or environment secrets.
- **Not a shared codebase.** Never import from the root `src/`: here `@/` means
  `site/src/`, and the two apps share no components or styles. Copy what you need.
- **Keep `src/proxy.ts`.** It does nothing (an empty matcher), but without it the build
  picks up the app's `src/proxy.ts` from the repo root, Turbopack's root in this
  workspace, and fails.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
