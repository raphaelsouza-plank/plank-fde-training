import { NonRetriableError } from "inngest";
import { z } from "zod";

import { modelFor } from "@/lib/routing";
import { documentSchemas, type DocumentKind } from "@/lib/document-model";
import {
  keepContact,
  saveDocument,
  toRequest,
  withRules,
  type DocumentRecord,
} from "@/lib/documents";
import { classify, extract, route } from "@/lib/extract";
import { fileOf, getItem, updateItem } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { type Team } from "@/lib/request-model";
import { createRequest, TEAM_LABELS } from "@/lib/requests";
import { withTrace } from "@/lib/tracing";

import { inngest } from "./client";
import { documentReceived, documentReviewed } from "./events";

/** The trace context of the workflow's model steps, by the prompt each one sends. */
const WORKFLOW = (prompt: string) => ({
  caller: "workflow",
  name: "document-approval",
  prompt,
});

/**
 * document-approval: a document in the inbox becomes a request, with a person's review
 * when WorkBot isn't sure of what it read. Each step writes its outcome to the inbox row,
 * so pages read the database, not the engine, and each step that needs the file reads
 * its bytes from the row: a step's result stays small, and a replay finds the same bytes.
 *
 * 1. classify and extract, on the small model, then the kind's rules (an invoice over
 *    5,000 is flagged for finance, and its flag waits for review);
 * 2. when fields need review: ask-for-review (the row awaits review, the reviewers are
 *    told which fields to check), then waitForEvent("review") for that document's
 *    document/reviewed, up to REVIEW_TIMEOUT; no answer runs expire, a rejection runs
 *    reject, and an approval's corrected fields are merged into the record;
 * 3. file (the request toRequest makes), attach (the record on the request, as a
 *    document), contact (the person it names, as a contact), store (the row, now stored) and notify (the uploader, with the link).
 *
 * The wait starts together with ask-for-review, so a reviewer who answers at once is
 * never missed. An approval's corrections are checked against the kind's schema. A
 * missing inbox row, or corrections that don't fit, fail the run without retries.
 *
 * retries: 3 means 3 retries after the first attempt, for each step: a model call that
 * fails 4 times fails the run, and the steps before it don't run again. Then onFailure
 * marks the row failed with the error, so a document never stays at received.
 */

/** How long a doubtful document waits for its review. */
export const REVIEW_TIMEOUT = "3d";

/** Where a reviewer finds a document: its row on the inbox page. */
export function inboxLink(id: string): string {
  return `/admin/inbox#${id}`;
}

/** Who reviews a document filed for `team`: until there are users, a team address. */
export function reviewersOf(team: Team): string {
  return `${team}-reviewers`;
}

/** The team a document's request goes to, from its kind and record. */
export function teamOf(
  kind: DocumentKind,
  record: Record<string, unknown>,
): Team {
  return toRequest(asRecord(kind, record)).team;
}

/** The record's shape, by kind, as toRequest takes it. */
function asRecord(kind: DocumentKind, data: Record<string, unknown>) {
  return { type: kind, data } as DocumentRecord;
}

/** A run whose inbox row is gone: retrying can't bring it back. */
function missing(id: string) {
  return new NonRetriableError(`There is no inbox item ${id}.`);
}

/** The inbox row a step works on; it exists for as long as its run does. */
async function itemOf(id: string) {
  const item = await getItem(id);
  if (!item) throw missing(id);
  return item;
}

/**
 * The record with a reviewer's corrections, checked against the kind's schema: keys the
 * schema doesn't have are dropped, and a value of the wrong type fails the run at once,
 * since no retry would make it fit.
 */
export function corrected(
  kind: DocumentKind,
  record: Record<string, unknown>,
  corrections: Record<string, unknown>,
): Record<string, unknown> {
  // An invoice extracted before it had a vendor email and phone has neither: null.
  const older =
    kind === "invoice" ? { vendorEmail: null, vendorPhone: null } : {};
  const parsed = documentSchemas[kind].safeParse({
    ...older,
    ...record,
    ...corrections,
  });
  if (!parsed.success) {
    throw new NonRetriableError(
      `The review's corrections don't fit the ${kind} schema: ${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data as Record<string, unknown>;
}

/** Retries after the first attempt, for each step. */
export const STEP_RETRIES = 3;

export const documentApproval = inngest.createFunction(
  {
    id: "document-approval",
    retries: STEP_RETRIES,
    triggers: [documentReceived],
    onFailure: async ({ event, error }) => {
      const id = (event.data.event.data as { id: string }).id;
      await updateItem(id, { status: "failed", error: error.message });
      return { id, status: "failed" as const };
    },
  },
  async ({ event, step }) => {
    const id = event.data.id;

    const kind = await step.run("classify", async () => {
      const file = await fileOf(id);
      if (!file) throw missing(id);
      const found = await withTrace(WORKFLOW("classify-v1"), async () =>
        classify((await route(file)).parts, modelFor("triage")),
      );
      await updateItem(id, { kind: found });
      return found;
    });

    const extracted = await step.run("extract", async () => {
      const file = await fileOf(id);
      if (!file) throw missing(id);
      // Routed again, as classify was: the same bytes take the same path.
      const { path, parts } = await route(file);
      const result = await withTrace(WORKFLOW("extract-v1"), async () =>
        extract(parts, documentSchemas[kind], modelFor("extract")),
      );
      // The kind's rules first, so a flagged invoice waits for a person's review.
      const { data: record, review } = withRules(
        kind,
        result.data as Record<string, unknown>,
        result.review,
      );
      await updateItem(id, {
        status: "extracted",
        record,
        confidence: result.confidence,
        review,
      });
      // The record, not the row: the engine keeps every step's result.
      return { record, confidence: result.confidence, review, path };
    });

    let record = extracted.record;
    if (extracted.review.length > 0) {
      // The wait is started with ask-for-review, not after it: Inngest matches only a
      // review sent once the wait exists, and ask-for-review is what tells the reviewers.
      const [answer] = await Promise.all([
        step.waitForEvent("review", {
          event: documentReviewed,
          match: "data.id",
          timeout: REVIEW_TIMEOUT,
        }),
        step.run("ask-for-review", async () => {
          const item = await itemOf(id);
          const team = teamOf(kind, record);
          await updateItem(id, { status: "awaiting_review" });
          await notify(
            reviewersOf(team),
            `Check ${extracted.review.join(", ")} on "${item.name}", then approve or reject it.`,
            inboxLink(id),
          );
          return { reviewers: reviewersOf(team), fields: extracted.review };
        }),
      ]);

      if (!answer) {
        await step.run("expire", async () => {
          const item = await itemOf(id);
          await updateItem(id, { status: "expired" });
          await notify(
            item.uploadedBy,
            `Nobody reviewed "${item.name}" within 3 days, so no request was filed.`,
            inboxLink(id),
          );
        });
        return { id, status: "expired" as const };
      }
      if (answer.data.decision === "rejected") {
        await step.run("reject", async () => {
          const item = await itemOf(id);
          await updateItem(id, { status: "rejected" });
          await notify(
            item.uploadedBy,
            `A reviewer rejected "${item.name}", so no request was filed.`,
            inboxLink(id),
          );
        });
        return { id, status: "rejected" as const };
      }
      record = corrected(kind, record, answer.data.corrected);
    }

    const filed = await step.run("file", async () => {
      const request = await createRequest(toRequest(asRecord(kind, record)));
      // Its id, title and team, not the request: a Date doesn't survive serialization.
      return { id: request.id, title: request.title, team: request.team };
    });

    // One write a step, so a retry of a later one never saves the record twice.
    const attached = await step.run("attach", async () => {
      const item = await itemOf(id);
      const saved = await saveDocument({
        requestId: filed.id,
        type: kind,
        name: item.name,
        data: record,
        confidence: extracted.confidence,
        review: extracted.review,
        // A run that read its file before the two paths remembers no path: unknown.
        path: extracted.path ?? null,
      });
      // The record as stored, after its rules: a Date doesn't survive serialization.
      return { type: saved.type, data: saved.data };
    });
    await step.run("contact", () => keepContact(attached));
    await step.run("store", async () => {
      await updateItem(id, { status: "stored", record, requestId: filed.id });
    });

    await step.run("notify", async () => {
      const item = await itemOf(id);
      await notify(
        item.uploadedBy,
        `Filed "${filed.title}" for ${TEAM_LABELS[filed.team]}.`,
        `/requests/${filed.id}`,
      );
    });

    return { id, status: "stored" as const, requestId: filed.id };
  },
);
