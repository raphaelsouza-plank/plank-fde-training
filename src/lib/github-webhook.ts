import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { config } from "@/lib/config";
import { applyIssueChange } from "@/lib/tickets";
import { type Issue } from "@/lib/unified";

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

/** An issues event, as the route's contract has parsed it. */
export type IssueEvent = {
  action: string;
  issue: Issue;
  repository: { full_name: string };
};

/**
 * Applies an issues event to the copy (`applyIssueChange`) when it is GITHUB_REPO's
 * (GitHub's names ignore case); another repository's, or any with GITHUB_REPO unset,
 * is ignored and changes nothing.
 */
export async function receiveIssueEvent(
  event: IssueEvent,
): Promise<"applied" | "ignored"> {
  const repo = config.githubRepo;
  const ours =
    repo &&
    event.repository.full_name.toLowerCase() ===
      `${repo.owner}/${repo.repo}`.toLowerCase();
  if (!ours) return "ignored";
  await applyIssueChange(repo, event.action, event.issue);
  return "applied";
}
