import { Inngest } from "inngest";

import { config } from "@/lib/config";

const signingKey = config.inngestSigningKey ?? undefined;

/**
 * WorkBot's Inngest client. With INNGEST_SIGNING_KEY set (Inngest's Vercel integration
 * sets it, with INNGEST_EVENT_KEY) it talks to Inngest Cloud. Without one it runs in dev
 * mode, against the local dev server that `pnpm inngest` starts, but only where
 * config.inngestDevAllowed (a local dev server or the tests): dev mode skips request
 * signatures, so a deployment without the key stays in cloud mode, where the SDK refuses
 * every unsigned call to /api/inngest. The keys and that rule come from config, so
 * INNGEST_DEV is never read.
 */
export const inngest = new Inngest({
  id: "workbot",
  eventKey: config.inngestEventKey ?? undefined,
  signingKey,
  isDev: !signingKey && config.inngestDevAllowed,
});
