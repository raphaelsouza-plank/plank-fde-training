import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import { getRecording, listRecordings, saveRecording } from "./recordings";
import { createRequest } from "./requests";

// The unit project runs on an in-memory database (PGlite); every test starts empty.
beforeEach(async () => {
  await query("DELETE FROM recordings");
  await query("DELETE FROM requests");
});

const scenes = [
  { at: 0, text: 'A slide that says "Scene 1".' },
  { at: 2, text: 'A slide that says "Scene 2".' },
];
const summary = [
  { from: 0, to: 0, text: '"Scene 1"' },
  { from: 2, to: 2, text: '"Scene 2"' },
];

async function request() {
  return createRequest({ title: "Printer jams", team: "operations" });
}

describe("recordings", () => {
  it("stores the scenes and timeline as JSON arrays, encoded once, and reads them back", async () => {
    const { id: requestId } = await request();

    const saved = await saveRecording({
      requestId,
      name: "walk.mp4",
      seconds: 9,
      scenes,
      summary,
    });

    expect(saved).toMatchObject({ requestId, name: "walk.mp4", seconds: 9 });
    expect(saved.scenes).toEqual(scenes);
    expect(await getRecording(saved.id)).toEqual(saved);
    // jsonb holds an array, not a string with an array in it.
    const [row] = await query(
      `SELECT jsonb_typeof(scenes) AS scenes, jsonb_typeof(summary) AS summary
       FROM recordings WHERE id = $1`,
      [saved.id],
    );
    expect(row).toEqual({ scenes: "array", summary: "array" });
  });

  it("lists a request's recordings oldest first, and only that request's", async () => {
    const one = await request();
    const other = await request();
    const first = await saveRecording({
      requestId: one.id,
      name: "first.mp4",
      seconds: null,
      scenes,
      summary,
    });
    const second = await saveRecording({
      requestId: one.id,
      name: "second.webm",
      seconds: 4.5,
      scenes,
      summary,
    });
    await saveRecording({
      requestId: other.id,
      name: "other.mp4",
      seconds: 1,
      scenes,
      summary,
    });

    expect((await listRecordings(one.id)).map((r) => r.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(first.seconds).toBeNull();
  });

  it("finds nothing for an unknown or malformed id", async () => {
    expect(await getRecording(crypto.randomUUID())).toBeUndefined();
    expect(await getRecording("not-an-id")).toBeUndefined();
    expect(await listRecordings("not-an-id")).toEqual([]);
  });

  it("deletes a request's recordings with the request", async () => {
    const { id: requestId } = await request();
    const saved = await saveRecording({
      requestId,
      name: "walk.mp4",
      seconds: 9,
      scenes,
      summary,
    });

    await query("DELETE FROM requests WHERE id = $1", [requestId]);

    expect(await getRecording(saved.id)).toBeUndefined();
  });
});
