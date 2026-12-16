import { chatModel } from "@/lib/chat";
import { documentSchemas, type DocumentKind } from "@/lib/document-model";
import { saveDocument, toRequest, type DocumentRecord } from "@/lib/documents";
import { classify, content, extract } from "@/lib/extract";
import { fileOf, getItem, updateItem } from "@/lib/inbox";
import { notify } from "@/lib/notify";
import { TEAM_LABELS, type Team } from "@/lib/request-model";
import { createRequest } from "@/lib/requests";

import { inngest } from "./client";
import { documentReceived, documentReviewed } from "./events";

/**
 * document-approval: a document in the inbox becomes a request, with a person's review
 * when WorkBot isn't sure of what it read. Each step writes its outcome to the inbox row,
 * so pages read the database, not the engine, and each step that needs the file reads
 * its bytes from the row: a step's result stays small, and a replay finds the same bytes.
 *
 * 1. classify and extract, on the small model;
 * 2. when fields need review: ask-for-review (the row awaits review, the reviewers are
 *    told which fields to check), then waitForEvent("review") for that document's
 *    document/reviewed, up to REVIEW_TIMEOUT; no answer runs expire, a rejection runs
 *    reject, and an approval's corrected fields are merged into the record;
 * 3. file (the request toRequest makes), attach (the record on the request, as a
 *    document, and on the row, now stored) and notify (the uploader, with the link).
 *
 * retries: 3 means 3 retries after the first attempt, for each step: a model call that
 * fails 4 times fails the run, and the steps before it don't run again. Then onFailure
 * marks the row failed with the error, so a document never stays at received.
 */

/** How long a doubtful document waits for its review. */
export const REVIEW_TIMEOUT = "3d";

/** Where a reviewer reads a document's row. */
export function inboxLink(id: string): string {
  return `/inbox/${id}`;
}

/** Who reviews a document filed for `team`: until there are users, a team address. */
export function reviewersOf(team: Team): string {
  return `${team}-reviewers`;
}

/** The record's shape, by kind, as toRequest takes it. */
function asRecord(kind: DocumentKind, data: Record<string, unknown>) {
  return { type: kind, data } as DocumentRecord;
}

/** The inbox row a step works on; it exists for as long as its run does. */
async function itemOf(id: string) {
  const item = await getItem(id);
  if (!item) throw new Error(`There is no inbox item ${id}.`);
  return item;
}

export const documentApproval = inngest.createFunction(
  {
    id: "document-approval",
    retries: 3,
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
      if (!file) throw new Error(`There is no inbox item ${id}.`);
      const found = await classify(await content(file), chatModel("small"));
      await updateItem(id, { kind: found });
      return found;
    });

    const extracted = await step.run("extract", async () => {
      const file = await fileOf(id);
      if (!file) throw new Error(`There is no inbox item ${id}.`);
      const result = await extract(
        await content(file),
        documentSchemas[kind],
        chatModel("small"),
      );
      const record = result.data as Record<string, unknown>;
      await updateItem(id, {
        status: "extracted",
        record,
        confidence: result.confidence,
        review: result.review,
      });
      // The record, not the row: the engine keeps every step's result.
      return { record, confidence: result.confidence, review: result.review };
    });

    let record = extracted.record;
    if (extracted.review.length > 0) {
      await step.run("ask-for-review", async () => {
        const item = await itemOf(id);
        const team = toRequest(asRecord(kind, record)).team;
        await updateItem(id, { status: "awaiting_review" });
        await notify(
          reviewersOf(team),
          `Check ${extracted.review.join(", ")} on "${item.name}", then approve or reject it.`,
          inboxLink(id),
        );
        return { reviewers: reviewersOf(team), fields: extracted.review };
      });

      const answer = await step.waitForEvent("review", {
        event: documentReviewed,
        match: "data.id",
        timeout: REVIEW_TIMEOUT,
      });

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
      record = { ...record, ...answer.data.corrected };
    }

    const filed = await step.run("file", async () => {
      const request = await createRequest(toRequest(asRecord(kind, record)));
      // Its id, title and team, not the request: a Date doesn't survive serialization.
      return { id: request.id, title: request.title, team: request.team };
    });

    await step.run("attach", async () => {
      const item = await itemOf(id);
      await saveDocument({
        requestId: filed.id,
        type: kind,
        name: item.name,
        data: record,
        confidence: extracted.confidence,
        review: extracted.review,
      });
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
