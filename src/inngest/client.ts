import { Inngest } from "inngest";

import { config } from "@/lib/config";

const signingKey = config.inngestSigningKey ?? undefined;

/**
 * WorkBot's Inngest client. With INNGEST_SIGNING_KEY set (Inngest's Vercel integration
 * sets it, with INNGEST_EVENT_KEY) it talks to Inngest Cloud; without one it runs in dev
 * mode, against the local dev server that `pnpm inngest` starts. The keys come from
 * config, so dev mode is decided by the missing key, never by INNGEST_DEV.
 */
export const inngest = new Inngest({
  id: "workbot",
  eventKey: config.inngestEventKey ?? undefined,
  signingKey,
  isDev: !signingKey,
});
