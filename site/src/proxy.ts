import { NextResponse } from "next/server";

/**
 * The site's own Proxy, which does nothing: its matcher is empty, so no request reaches
 * it. It exists because, in this pnpm workspace, Turbopack's root is the repo root, and
 * a site without a proxy file of its own picks up the WorkBot app's `src/proxy.ts`, whose
 * `@/lib/posthog` import doesn't exist here, and the build fails. Keep this file even
 * though it looks unused.
 */
export function proxy() {
  return NextResponse.next();
}

export const config = {
  matcher: [],
};
