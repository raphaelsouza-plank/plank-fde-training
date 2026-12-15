import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  askRecording,
  clock,
  describeFrames,
  duration,
  extractFrames,
  formatSpan,
  pngSize,
  splitPngs,
  summarize,
  VideoError,
  type Frame,
  type Scene,
} from "./video";

// Real ffmpeg on recordings it generates here; only the model is scripted. These tests
// need ffmpeg and ffprobe on the machine (`brew install ffmpeg`; CI installs them).
let dir: string;
let pattern: string;
let wide: string;
let raw: string;

/** A test-pattern recording, made by ffmpeg: `seconds` long at `size`. */
function testPattern(file: string, seconds: number, size: string) {
  execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc=duration=${seconds}:size=${size}:rate=10`,
    "-pix_fmt",
    "yuv420p",
    file,
  ]);
}

beforeAll(() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
  } catch {
    throw new Error(
      "The video tests need ffmpeg and ffprobe: run brew install ffmpeg.",
    );
  }
  dir = mkdtempSync(join(tmpdir(), "workbot-video-"));
  pattern = join(dir, "pattern.mp4");
  wide = join(dir, "wide.mp4");
  raw = join(dir, "raw.h264");
  testPattern(pattern, 5, "320x240");
  testPattern(wide, 1, "1600x900");
  // A raw H.264 stream states no duration, like many browser-made WebM recordings.
  testPattern(raw, 3, "320x240");
}, 30_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("extractFrames", () => {
  it("takes a frame at 0 s and one every 2 s from a 5-second test pattern, each a whole PNG", async () => {
    const frames = await extractFrames(pattern);

    expect(frames.map((frame) => frame.at)).toEqual([0, 2, 4]);
    for (const frame of frames) {
      expect(frame.png.subarray(1, 4).toString()).toBe("PNG");
      expect(frame.png.subarray(-8, -4).toString()).toBe("IEND");
      expect(pngSize(frame.png)).toEqual({ width: 320, height: 240 });
    }
    expect(await duration(pattern)).toBeCloseTo(5, 0);
  }, 20_000);

  it("scales a 1600-pixel-wide recording down to 1024, keeping its shape", async () => {
    const [frame] = await extractFrames(wide);

    expect(pngSize(frame!.png)).toEqual({ width: 1024, height: 576 });
  }, 20_000);

  it("takes a frame every n seconds, at most `limit`", async () => {
    const frames = await extractFrames(pattern, { every: 1, limit: 3 });

    expect(frames.map((frame) => frame.at)).toEqual([0, 1, 2]);
  }, 20_000);

  it("gives no length, but still the frames, for a recording that doesn't state its duration", async () => {
    expect(await duration(raw)).toBeNull();
    expect((await extractFrames(raw)).map((frame) => frame.at)).toEqual([0, 2]);
  }, 20_000);

  it("refuses every of 0, and says to install ffmpeg when it is missing", async () => {
    await expect(extractFrames(pattern, { every: 0 })).rejects.toThrow(
      "every must be over 0 seconds.",
    );
    vi.stubEnv("PATH", join(dir, "no-such-bin"));
    await expect(extractFrames(pattern)).rejects.toThrow(
      "ffmpeg isn't installed: run brew install ffmpeg.",
    );
    await expect(duration(pattern)).rejects.toThrow("ffprobe isn't installed");
  });

  it("throws a VideoError for a file ffmpeg can't read", async () => {
    await expect(extractFrames(join(dir, "missing.mp4"))).rejects.toThrow(
      VideoError,
    );
    await expect(duration(join(dir, "missing.mp4"))).rejects.toThrow(
      VideoError,
    );
  }, 20_000);
});

describe("splitPngs", () => {
  it("cuts PNGs written one after another, and keeps a frame whose bytes contain a signature", async () => {
    const [a, b] = (await extractFrames(pattern, { limit: 2 })).map(
      (frame) => frame.png,
    );
    expect(splitPngs(Buffer.concat([a!, b!]))).toEqual([a, b]);

    // A chunk whose data holds the PNG signature doesn't cut the frame there.
    const signature = a!.subarray(0, 8);
    const chunk = Buffer.alloc(12 + signature.length);
    chunk.writeUInt32BE(signature.length, 0);
    chunk.write("tEXt", 4, "latin1");
    signature.copy(chunk, 8);
    const tricky = Buffer.concat([a!.subarray(0, 33), chunk, a!.subarray(33)]);
    expect(splitPngs(Buffer.concat([tricky, b!]))).toEqual([tricky, b]);
  }, 20_000);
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

type Part = { type: string; text?: string; mediaType?: string };

/** A test model that answers each call with the next of its set replies, keeping the calls. */
function scripted(...replies: (string | object)[]) {
  const queue = [...replies];
  const calls: { system: string; parts: Part[] }[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const system = prompt.find((message) => message.role === "system");
      const user = prompt.find((message) => message.role === "user");
      calls.push({
        system: system && "content" in system ? String(system.content) : "",
        parts: (user?.content ?? []) as Part[],
      });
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
  return { model, calls };
}

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const frames: Frame[] = [0, 2, 4, 6, 8].map((at) => ({ at, png: PNG }));

describe("describeFrames", () => {
  it("sends the frames 3 a call, each after a text part with its time, and returns a note per frame", async () => {
    const { model, calls } = scripted(
      {
        frames: [
          { at: 0, text: 'A slide that says "Scene 1: Log in".' },
          { at: 2, text: 'A slide that says "Scene 1: Log in".' },
          { at: 4, text: 'A slide that says "Scene 2: Open the report".' },
        ],
      },
      {
        frames: [
          { at: 6, text: 'A slide that says "Scene 3: Send it".' },
          { at: 8, text: 'A slide that says "Scene 3: Send it".' },
        ],
      },
    );

    const scenes = await describeFrames(frames, model, { batch: 3 });

    expect(calls).toHaveLength(2);
    const first = calls[0]!.parts;
    expect(first.filter((part) => part.type === "file")).toHaveLength(3);
    expect(first.map((part) => part.type)).toEqual([
      "text",
      "file",
      "text",
      "file",
      "text",
      "file",
    ]);
    expect(first[0]!.text).toBe("Frame at 0:00 (at: 0):");
    expect(first[4]!.text).toBe("Frame at 0:04 (at: 4):");
    expect(first[1]!.mediaType).toBe("image/png");
    expect(calls[1]!.parts.filter((part) => part.type === "file")).toHaveLength(
      2,
    );
    expect(scenes.map((scene) => scene.at)).toEqual([0, 2, 4, 6, 8]);
    expect(scenes[2]!.text).toContain("Scene 2: Open the report");
  });
});

const scenes: Scene[] = [
  { at: 0, text: 'A slide that says "Scene 1: Log in".' },
  { at: 2, text: 'A slide that says "Scene 1: Log in".' },
  { at: 4, text: 'A slide that says "Scene 2: Open the report".' },
  { at: 6, text: 'A slide that says "Scene 3: Send it".' },
];

describe("describeFrames, when replies don't line up", () => {
  it("never gives a frame another frame's note: unmatched frames get (no note), and position counts only when the counts match", async () => {
    const three = frames.slice(0, 3);
    const short = scripted({
      frames: [
        { at: 0, text: "First." },
        { at: 6, text: "A time that isn't in the batch." },
      ],
    });
    expect(
      (await describeFrames(three, short.model, { batch: 3 })).map(
        (scene) => scene.text,
      ),
    ).toEqual(["First.", "(no note)", "(no note)"]);

    const renumbered = scripted({
      frames: [
        { at: 1, text: "A." },
        { at: 3, text: "B." },
        { at: 5, text: "C." },
      ],
    });
    expect(
      (await describeFrames(three, renumbered.model, { batch: 3 })).map(
        (scene) => scene.text,
      ),
    ).toEqual(["A.", "B.", "C."]);
  });

  it("runs at most 3 calls at a time and keeps the notes in frame order when later calls finish first", async () => {
    let inFlight = 0;
    let most = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        inFlight++;
        most = Math.max(most, inFlight);
        const user = prompt.find((message) => message.role === "user");
        const at = Number(/at: (\d+)/.exec(JSON.stringify(user?.content))?.[1]);
        // Later frames answer sooner.
        await new Promise((resolve) => setTimeout(resolve, 50 - at * 5));
        inFlight--;
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ frames: [{ at, text: `Note ${at}.` }] }),
            },
          ],
          finishReason: { unified: "stop", raw: undefined },
          usage,
          warnings: [],
        };
      },
    });
    const progress: number[] = [];

    const scenes = await describeFrames(frames, model, {
      batch: 1,
      onBatch: (done) => progress.push(done),
    });

    expect(scenes.map((scene) => scene.text)).toEqual([
      "Note 0.",
      "Note 2.",
      "Note 4.",
      "Note 6.",
      "Note 8.",
    ]);
    expect(most).toBe(3);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("summarize and askRecording", () => {
  it("writes the timeline as spans from 0:00, merging frames that show the same thing", async () => {
    const { model, calls } = scripted({
      spans: [
        { from: 4, to: 4, text: '"Scene 2: Open the report"' },
        { from: 0, to: 2, text: '"Scene 1: Log in"' },
        { from: 6, to: 6, text: '"Scene 3: Send it"' },
      ],
    });

    const spans = await summarize(scenes, model);

    expect(spans.map(formatSpan)).toEqual([
      '0:00–0:02  "Scene 1: Log in"',
      '0:04–0:04  "Scene 2: Open the report"',
      '0:06–0:06  "Scene 3: Send it"',
    ]);
    expect(calls[0]!.parts[0]!.text).toContain(
      '0:04 (4 s): A slide that says "Scene 2: Open the report".',
    );
    expect(calls[0]!.system).toContain("Merge consecutive notes");
    expect(await summarize([], model)).toEqual([]);
  });

  it("answers a question from the notes in one text call, with the time", async () => {
    const { model, calls } = scripted(
      'The second scene said "Open the report", at 0:04.',
    );

    const answer = await askRecording(
      scenes,
      "What did the second scene say?",
      model,
    );

    expect(answer).toBe('The second scene said "Open the report", at 0:04.');
    expect(calls).toHaveLength(1);
    const prompt = calls[0]!.parts[0]!.text!;
    expect(prompt).toContain("0:06 (6 s): A slide that says");
    expect(prompt).toContain("Question: What did the second scene say?");
    expect(calls[0]!.parts.some((part) => part.type === "file")).toBe(false);
  });

  it("shows seconds as m:ss", () => {
    expect([0, 4, 59.6, 61, 600].map(clock)).toEqual([
      "0:00",
      "0:04",
      "1:00",
      "1:01",
      "10:00",
    ]);
  });
});
