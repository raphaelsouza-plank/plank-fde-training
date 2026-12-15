/**
 * Attaching a real recording to a request and asking about it, run only by `pnpm
 * test:live` (only this one: `pnpm test:live recordings.live -t "request recordings"`). It needs Chrome,
 * ffmpeg and ANTHROPIC_API_KEY in `.env.local`. Chrome draws 3 labeled scenes and ffmpeg
 * stitches them into 9 seconds; attachRecording has Claude Haiku 5.5 describe the 5
 * frames (1 call) and write the timeline (1 call), and askAboutRecording answers a
 * question (1 call): about $0.001, at most about $0.003. Everything is stored in the
 * live tests' in-memory database. Skipped with LIVE_PROVIDER=claude.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { sceneVideo } from "@/lib/fixtures/scene-video";
import { listRecordings } from "@/lib/recordings";
import { createRequest } from "@/lib/requests";
import { formatSpan } from "@/lib/video";

import { askAboutRecording, attachRecording } from "./actions";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

const viaCli = process.env.LIVE_PROVIDER === "claude";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("request recordings", () => {
  it("attaches a 3-scene recording with a timeline from 0:00, and answers which scene said what, with a time", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const dir = mkdtempSync(join(tmpdir(), "workbot-recording-live-"));
    try {
      const path = join(dir, "walk.mp4");
      await sceneVideo(
        [
          "Scene 1: Open the requests page",
          "Scene 2: The printer request is urgent",
          "Scene 3: Assign it to Operations",
        ],
        path,
      );
      const request = await createRequest({
        title: "Printer request walkthrough",
        team: "operations",
      });
      const form = new FormData();
      form.set(
        "recording",
        new File([readFileSync(path)], "walk.mp4", { type: "video/mp4" }),
      );

      const attached = await attachRecording(request.id, { error: null }, form);
      expect(attached).toEqual({ error: null });
      const [recording] = await listRecordings(request.id);
      console.info(
        `${recording!.name}: ${recording!.seconds} s\n${recording!.summary.map(formatSpan).join("\n")}`,
      );
      expect(recording!.seconds).toBeCloseTo(9, 0);
      expect(formatSpan(recording!.summary[0]!)).toMatch(/^0:00–/);

      const question = new FormData();
      question.set("question", "What did the second scene say?");
      const asked = await askAboutRecording(
        recording!.id,
        { question: "", answer: null, error: null },
        question,
      );
      console.info(`Q: ${asked.question}\nA: ${asked.answer}`);
      expect(asked.error).toBeNull();
      expect(asked.answer).toMatch(/printer request is urgent/i);
      expect(asked.answer).toMatch(/0:0[3-5]/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
