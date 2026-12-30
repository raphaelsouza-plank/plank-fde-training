import { existsSync, readFileSync } from "node:fs";

import { MockLanguageModelV4 } from "ai/test";
import { refresh } from "next/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { track } from "@/lib/analytics";
import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { getRecording, listRecordings, saveRecording } from "@/lib/recordings";
import { createRequest, getRequest } from "@/lib/requests";
import { duration, extractFrames, VideoError } from "@/lib/video";

import {
  askAboutRecording,
  attachRecording,
  changeStatus,
  type AskState,
} from "./actions";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

// refresh() only works inside a real Server Action request; record the calls instead.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

// Analytics is tested on its own; here, only which events the action records.
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

// The caller's IP, for the hourly budget.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.7" }),
  // No visitor cookie: the calls are traced as api.
  cookies: async () => ({ get: () => undefined }),
}));

// ffmpeg is faked here (src/lib/video.test.ts runs the real one); the frame notes, the
// timeline and the answers are the real code on a scripted small model.
const video = vi.hoisted(() => ({
  seen: [] as { path: string; bytes: string }[],
}));
vi.mock("@/lib/video", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/video")>();
  return { ...actual, extractFrames: vi.fn(), duration: vi.fn() };
});
const model = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/routing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/routing")>();
  return { ...actual, modelFor: () => model.current };
});
// The real reads, wrapped so a test can make one fail like a database would.
vi.mock("@/lib/recordings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/recordings")>();
  return { ...actual, getRecording: vi.fn(actual.getRecording) };
});
vi.mock("@/lib/requests", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/requests")>();
  return { ...actual, getRequest: vi.fn(actual.getRequest) };
});

beforeEach(async () => {
  await query("DELETE FROM recordings");
  await query("DELETE FROM requests");
  await query("DELETE FROM chat_requests");
  vi.mocked(refresh).mockClear();
  vi.mocked(track).mockClear();
  vi.mocked(extractFrames).mockClear();
  vi.mocked(duration).mockClear();
  video.seen = [];
  vi.mocked(extractFrames).mockImplementation(async (path) => {
    video.seen.push({ path, bytes: readFileSync(path, "utf8") });
    return [0, 2, 4].map((at) => ({ at, png: Buffer.from("png") }));
  });
  vi.mocked(duration).mockResolvedValue(5.2);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function stored() {
  return createRequest({ title: "Fix the login page", team: "engineering" });
}

describe("changeStatus", () => {
  it("updates the request's status and refreshes the page", async () => {
    const request = await stored();

    await changeStatus(request.id, "in_progress");

    expect((await getRequest(request.id))?.status).toBe("in_progress");
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("can move a request back to open", async () => {
    const request = await stored();
    await changeStatus(request.id, "done");

    await changeStatus(request.id, "open");

    expect((await getRequest(request.id))?.status).toBe("open");
  });

  it("ignores a status that does not exist", async () => {
    const request = await stored();

    await changeStatus(request.id, "archived");

    expect((await getRequest(request.id))?.status).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores an id that is not a uuid", async () => {
    await stored();

    await expect(changeStatus("not-an-id", "done")).resolves.toBeUndefined();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("ignores an unknown id", async () => {
    const request = await stored();

    await changeStatus(crypto.randomUUID(), "done");

    expect((await getRequest(request.id))?.status).toBe("open");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("records request_status_changed with the status before and after", async () => {
    const request = await stored();

    await changeStatus(request.id, "in_progress");

    expect(track).toHaveBeenCalledExactlyOnceWith("request_status_changed", {
      requestId: request.id,
      team: "engineering",
      priority: request.priority,
      previousStatus: "open",
      status: "in_progress",
    });
  });

  it.each([
    ["a status that does not exist", "archived", "real"],
    ["an unknown id", "done", "unknown"],
    ["an id that is not a uuid", "done", "not-a-uuid"],
  ])("records nothing for %s", async (_, status, which) => {
    const request = await stored();
    const id =
      which === "real"
        ? request.id
        : which === "unknown"
          ? crypto.randomUUID()
          : "not-an-id";

    await changeStatus(id, status);

    expect(track).not.toHaveBeenCalled();
  });
});

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 20, text: 20, reasoning: undefined },
};

/** A test model that answers each call with the next of its set replies. */
function scripted(...replies: (string | object)[]) {
  const queue = [...replies];
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = queue.shift()!;
      return {
        content: [
          {
            type: "text",
            text: typeof reply === "string" ? reply : JSON.stringify(reply),
          },
        ],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

const NOTES = {
  frames: [
    { at: 0, text: 'A slide that says "Scene 1: Log in".' },
    { at: 2, text: 'A slide that says "Scene 1: Log in".' },
    { at: 4, text: 'A slide that says "Scene 2: Open the report".' },
  ],
};
const TIMELINE = {
  spans: [
    { from: 0, to: 2, text: '"Scene 1: Log in"' },
    { from: 4, to: 4, text: '"Scene 2: Open the report"' },
  ],
};

/** The upload form's data: one file under "recording". */
function upload(contents = "fake video bytes", name = "walk.mp4") {
  const form = new FormData();
  form.set("recording", new File([contents], name, { type: "video/mp4" }));
  return form;
}

describe("attachRecording", () => {
  it("reads the recording from a temporary file, stores only the notes and the timeline, tracks it and refreshes, then removes the file", async () => {
    const request = await stored();
    model.current = scripted(NOTES, TIMELINE);

    const state = await attachRecording(request.id, { error: null }, upload());

    expect(state).toEqual({ error: null });
    expect(video.seen).toHaveLength(1);
    expect(video.seen[0]!.bytes).toBe("fake video bytes");
    expect(video.seen[0]!.path).toMatch(/recording\.mp4$/);
    // At most 80 frames: 10 batches of 8, one hour's turns.
    expect(extractFrames).toHaveBeenCalledWith(video.seen[0]!.path, {
      limit: 80,
    });
    expect(existsSync(video.seen[0]!.path)).toBe(false);
    const [listed] = await listRecordings(request.id);
    const recording = await getRecording(listed!.id);
    expect(listed).not.toHaveProperty("scenes");
    expect(recording).toMatchObject({
      requestId: request.id,
      name: "walk.mp4",
      seconds: 5.2,
      scenes: [
        { at: 0, text: NOTES.frames[0]!.text },
        { at: 2, text: NOTES.frames[1]!.text },
        { at: 4, text: NOTES.frames[2]!.text },
      ],
      summary: TIMELINE.spans,
    });
    expect(track).toHaveBeenCalledExactlyOnceWith("recording_attached", {
      requestId: request.id,
      seconds: 5.2,
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("says recordings can't be read on a server without ffmpeg, and still removes the file", async () => {
    const request = await stored();
    vi.mocked(extractFrames).mockImplementation(async (path) => {
      video.seen.push({ path, bytes: "" });
      throw new VideoError("ffmpeg isn't installed: run brew install ffmpeg.");
    });

    const state = await attachRecording(request.id, { error: null }, upload());

    expect(state.error).toBe(
      "Recordings can't be read on this server: it has no ffmpeg.",
    );
    expect(existsSync(video.seen[0]!.path)).toBe(false);
    expect(await listRecordings(request.id)).toEqual([]);
    expect(track).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refuses a missing or empty file, an unknown request, and a file ffmpeg can't read, storing nothing", async () => {
    const request = await stored();

    expect(
      (await attachRecording(request.id, { error: null }, new FormData()))
        .error,
    ).toBe("Choose a recording to attach.");
    expect(
      (await attachRecording(request.id, { error: null }, upload(""))).error,
    ).toBe("Choose a recording to attach.");
    expect(
      (await attachRecording(crypto.randomUUID(), { error: null }, upload()))
        .error,
    ).toBe("This request no longer exists.");

    vi.mocked(extractFrames).mockRejectedValue(
      new VideoError("ffmpeg failed: Invalid data found"),
    );
    expect(
      (await attachRecording(request.id, { error: null }, upload())).error,
    ).toBe("That file couldn't be read as a video.");
    expect(await listRecordings(request.id)).toEqual([]);
  });

  it("counts against the hourly budget shared with the chat, before the file is written or ffmpeg runs", async () => {
    const request = await stored();
    await query(
      `INSERT INTO chat_requests (ip) SELECT '203.0.113.7' FROM generate_series(1, $1)`,
      [CHAT_REQUESTS_PER_HOUR],
    );
    model.current = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("The model must not be called.");
      },
    });

    const state = await attachRecording(request.id, { error: null }, upload());

    expect(state.error).toBe(
      "You reached the hourly limit for WorkBot. Try again later.",
    );
    expect(extractFrames).not.toHaveBeenCalled();
    expect(duration).not.toHaveBeenCalled();
    expect(await listRecordings(request.id)).toEqual([]);
  });

  it("costs one hourly turn per 8 frames, and refuses a recording that needs more turns than are left", async () => {
    const request = await stored();
    const frames = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        at: index * 2,
        png: Buffer.from("png"),
      }));
    vi.mocked(extractFrames).mockResolvedValue(frames(20));
    const notes = (from: number, count: number) => ({
      frames: Array.from({ length: count }, (_, index) => ({
        at: (from + index) * 2,
        text: `Frame ${from + index}.`,
      })),
    });
    model.current = scripted(notes(0, 8), notes(8, 8), notes(16, 4), TIMELINE);
    const used = async () =>
      (
        (await query(
          `SELECT count(*)::int AS n FROM chat_requests WHERE ip = '203.0.113.7'`,
        )) as [{ n: number }]
      )[0].n;

    // 20 frames are 3 calls: 3 turns.
    expect(
      await attachRecording(request.id, { error: null }, upload()),
    ).toEqual({ error: null });
    expect(await used()).toBe(3);

    // With 2 turns left, the first is taken and the recording is refused.
    await query(
      `INSERT INTO chat_requests (ip) SELECT '203.0.113.7' FROM generate_series(1, $1)`,
      [CHAT_REQUESTS_PER_HOUR - 3 - 2],
    );
    model.current = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("The model must not be called.");
      },
    });
    const refused = await attachRecording(
      request.id,
      { error: null },
      upload(),
    );
    expect(refused.error).toBe(
      "That recording needs 3 of your hourly turns (one per 16 seconds), and you have 2. Attach a shorter one, or try again later.",
    );
    expect(await used()).toBe(CHAT_REQUESTS_PER_HOUR - 1);
    expect(await listRecordings(request.id)).toHaveLength(1);
  });

  it("shows an error instead of failing when the database does", async () => {
    vi.mocked(getRequest).mockRejectedValueOnce(new Error("connection lost"));

    const state = await attachRecording(
      crypto.randomUUID(),
      { error: null },
      upload(),
    );

    expect(state.error).toBe("WorkBot couldn't read the recording. Try again.");
    expect(extractFrames).not.toHaveBeenCalled();
  });
});

describe("askAboutRecording", () => {
  const INITIAL: AskState = { question: "", answer: null, error: null };

  async function recording() {
    const request = await stored();
    return saveRecording({
      requestId: request.id,
      name: "walk.mp4",
      seconds: 5.2,
      scenes: NOTES.frames,
      summary: TIMELINE.spans,
    });
  }

  function ask(question: string) {
    const form = new FormData();
    form.set("question", question);
    return form;
  }

  it("answers from the stored notes with the time, returning the question and the answer", async () => {
    const { id } = await recording();
    model.current = scripted(
      'The second scene said "Open the report", at 0:04.',
    );

    const state = await askAboutRecording(
      id,
      INITIAL,
      ask("  What did the second scene say? "),
    );

    expect(state).toEqual({
      question: "What did the second scene say?",
      answer: 'The second scene said "Open the report", at 0:04.',
      error: null,
    });
    expect(await getRecording(id)).toBeDefined();
  });

  it("refuses an empty question or an unknown recording without calling the model", async () => {
    const { id } = await recording();
    model.current = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("The model must not be called.");
      },
    });

    expect((await askAboutRecording(id, INITIAL, ask("   "))).error).toBe(
      "Ask a question.",
    );
    expect(
      (await askAboutRecording(crypto.randomUUID(), INITIAL, ask("Why?")))
        .error,
    ).toBe("This recording is gone.");
  });

  it("says WorkBot couldn't answer when the database fails", async () => {
    vi.mocked(getRecording).mockRejectedValueOnce(new Error("connection lost"));

    const state = await askAboutRecording(
      crypto.randomUUID(),
      INITIAL,
      ask("Why?"),
    );

    expect(state).toEqual({
      question: "Why?",
      answer: null,
      error: "WorkBot couldn't answer. Try again.",
    });
  });

  it("says WorkBot couldn't answer when the model fails", async () => {
    const { id } = await recording();
    model.current = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error("overloaded");
      },
    });

    const state = await askAboutRecording(id, INITIAL, ask("Why?"));

    expect(state).toEqual({
      question: "Why?",
      answer: null,
      error: "WorkBot couldn't answer. Try again.",
    });
  });
});
