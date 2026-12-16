import { serve } from "inngest/next";

import { inngest } from "@/inngest/client";
import { functions } from "@/inngest/functions";

/**
 * Inngest's serve handler, the one route this repository doesn't write itself (see
 * src/app/api/CLAUDE.md): GET answers what the app serves (its functions, which is how
 * the engine learns them), PUT registers them with the engine, and POST runs a step.
 * The dev server or Inngest Cloud calls it; Cloud signs its calls with the signing key.
 */
export const { GET, POST, PUT } = serve({ client: inngest, functions });
