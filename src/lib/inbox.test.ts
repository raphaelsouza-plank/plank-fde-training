import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import {
  deleteItem,
  fileOf,
  getItem,
  listInbox,
  receive,
  updateItem,
  waitingSince,
} from "./inbox";
import { createRequest } from "./requests";

beforeEach(async () => {
  await query("DELETE FROM inbox");
  await query("DELETE FROM requests");
});

const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x10]);

function pdf(name = "invoice.pdf") {
  return receive({
    name,
    mediaType: "application/pdf",
    bytes: BYTES,
    uploadedBy: "dana@acme.example",
  });
}

describe("the inbox", () => {
  it("receives a document at received, and gives its bytes back exactly", async () => {
    const item = await pdf();

    expect(item).toMatchObject({
      name: "invoice.pdf",
      mediaType: "application/pdf",
      uploadedBy: "dana@acme.example",
      status: "received",
      kind: null,
      record: null,
      requestId: null,
    });
    expect(await fileOf(item.id)).toEqual({
      kind: "file",
      data: BYTES,
      mediaType: "application/pdf",
    });
    expect(await fileOf("not-an-id")).toBeUndefined();
  });

  it("writes a step's outcome to the row, the record and review as values", async () => {
    const item = await pdf();
    const request = await createRequest({ title: "Pay Acme", team: "finance" });

    await updateItem(item.id, {
      status: "extracted",
      kind: "invoice",
      record: { vendor: "Acme", total: 10 },
      confidence: { vendor: 1, total: 0.4 },
      review: ["total"],
    });
    const stored = await updateItem(item.id, {
      status: "stored",
      requestId: request.id,
    });

    expect(stored).toMatchObject({
      status: "stored",
      kind: "invoice",
      record: { vendor: "Acme", total: 10 },
      confidence: { vendor: 1, total: 0.4 },
      review: ["total"],
      requestId: request.id,
    });
    expect(await getItem(item.id)).toEqual(stored);
    const [raw] = await query(
      "SELECT jsonb_typeof(record) AS record FROM inbox WHERE id = $1",
      [item.id],
    );
    expect(raw).toEqual({ record: "object" });
  });

  it("deletes a row and its bytes", async () => {
    const item = await pdf();

    expect(await deleteItem(item.id)).toBe(true);
    expect(await getItem(item.id)).toBeUndefined();
    expect(await deleteItem(item.id)).toBe(false);
  });

  it("lists the newest first, or one status", async () => {
    const first = await pdf("first.pdf");
    const second = await pdf("second.pdf");
    await updateItem(first.id, { status: "failed", error: "boom" });

    expect((await listInbox()).map((item) => item.name)).toEqual([
      "second.pdf",
      "first.pdf",
    ]);
    expect((await listInbox("failed")).map((item) => item.id)).toEqual([
      first.id,
    ]);
    expect((await listInbox("received")).map((item) => item.id)).toEqual([
      second.id,
    ]);
  });

  it("finds the rows awaiting review since a time, oldest first", async () => {
    const old = await pdf("old.pdf");
    const fresh = await pdf("fresh.pdf");
    await updateItem(old.id, { status: "awaiting_review" });
    await updateItem(fresh.id, { status: "awaiting_review" });
    await query(
      "UPDATE inbox SET updated_at = now() - interval '2 days' WHERE id = $1",
      [old.id],
    );

    expect((await waitingSince(24)).map((item) => item.id)).toEqual([old.id]);
    expect(await waitingSince(72)).toEqual([]);
  });
});
