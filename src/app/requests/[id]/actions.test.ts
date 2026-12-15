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

// refresh() only works inside a real Server Action request; record the calls instead.
vi.mock("next/cache", () => ({ refresh: vi.fn() }));

// Analytics is tested on its own; here, only which events the action records.
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

// The caller's IP, for the hourly budget.
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.7" }),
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
vi.mock("@/lib/chat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat")>();
  return { ...actual, chatModel: () => model.current };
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
    expect(existsSync(video.seen[0]!.path)).toBe(false);
    const [recording] = await listRecordings(request.id);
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
