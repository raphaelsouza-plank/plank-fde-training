import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { config } from "@/lib/config";
import { applyIssueChange } from "@/lib/tickets";
import { IssueSchema } from "@/lib/unified";

/**
 * GitHub's webhook for the copy of the tickets (/api/webhooks/github): the signature
 * check over the raw body, and the issues events of GITHUB_REPO applied to the copy, so
 * a change shows without waiting for the next pull.
 */

/**
 * True when `header` is X-Hub-Signature-256's `sha256=<hex>`, the HMAC-SHA256 of `body`
 * under `secret`, compared in constant time; any other header, of any length, is false.
 */
export function signatureMatches(
  secret: string,
  body: Uint8Array,
  header: string,
): boolean {
  const expected = Buffer.from(
    `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  );
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** How far ahead of this server's clock a delivery's `updated_at` may be. */
const MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

/**
 * GitHub's issues event: the action, the issue in the shape the pulls parse
 * (IssueSchema), and the repository it belongs to. Fields GitHub adds are ignored.
 */
export const IssueEventSchema = z.object({
  action: z.string().min(1),
  // The pulls take GitHub's word; a delivery must carry a real state and date, and a
  // date over a day ahead, which would freeze the row against every later version, is
  // refused.
  issue: IssueSchema.extend({
    state: z.enum(["open", "closed"]),
    updated_at: z.iso
      .datetime({ offset: true })
      .refine(
        (date) => Date.parse(date) <= Date.now() + MAX_AHEAD_MS,
        "updated_at can't be more than a day ahead.",
      ),
  }),
  repository: z.object({ full_name: z.string().min(1) }),
});
type IssueEvent = z.infer<typeof IssueEventSchema>;

/**
 * Applies an issues event to the copy (`applyIssueChange`) when it is GITHUB_REPO's
 * (GitHub's names ignore case); another repository's, or any with GITHUB_REPO unset,
 * is ignored and changes nothing.
 */
export async function receiveIssueEvent(event: IssueEvent): Promise<void> {
  const repo = config.githubRepo;
  const ours =
    repo &&
    event.repository.full_name.toLowerCase() ===
      `${repo.owner}/${repo.repo}`.toLowerCase();
  if (ours) await applyIssueChange(repo, event.action, event.issue);
}
