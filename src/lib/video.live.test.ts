/**
 * Notes on a real recording, run only by `pnpm test:live` (only this one: `pnpm
 * test:live src/lib/video.live.test.ts`). It needs Chrome (or Playwright's Chromium),
 * ffmpeg and ANTHROPIC_API_KEY in `.env.local`. Chrome draws 3 labeled scenes and ffmpeg
 * stitches them into 9 seconds (3 a scene); the small model, Claude Haiku 5.5, describes
 * the 5 frames (one every 2 seconds) in 1 call, writes the timeline in another and
 * answers in a third. That spends the key owner's credit: about $0.002, at most about
 * $0.003 (5 images of 1024×576, and 4,600 output tokens at most). The Claude CLI has no
 * AI SDK adapter, so it is skipped with LIVE_PROVIDER=claude.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { chatModel } from "./chat";
import { sceneVideo } from "./fixtures/scene-video";
import {
  askRecording,
  describeFrames,
  extractFrames,
  formatSpan,
  summarize,
} from "./video";

const viaCli = process.env.LIVE_PROVIDER === "claude";

const LABELS = [
  "Scene 1: Open the requests page",
  "Scene 2: The printer request is urgent",
  "Scene 3: Assign it to Operations",
];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.skipIf(viaCli)("video notes", () => {
  it("reads each scene's label, writes a timeline from 0:00, and says which scene said what", async () => {
    vi.stubEnv("LLM_PROVIDER", "anthropic");
    const dir = mkdtempSync(join(tmpdir(), "workbot-video-live-"));
    try {
      const file = join(dir, "walk.mp4");
      await sceneVideo(LABELS, file);
      const model = chatModel("small");

      const frames = await extractFrames(file);
      expect(frames.map((frame) => frame.at)).toEqual([0, 2, 4, 6, 8]);

      const scenes = await describeFrames(frames, model);
      console.info(scenes.map((s) => `${s.at}: ${s.text}`).join("\n"));
      expect(scenes[0]!.text).toMatch(/requests page/i);
      expect(scenes[2]!.text).toMatch(/printer request is urgent/i);
      expect(scenes[4]!.text).toMatch(/assign it to operations/i);

      const spans = await summarize(scenes, model);
      console.info(spans.map(formatSpan).join("\n"));
      expect(formatSpan(spans[0]!)).toMatch(/^0:00–/);
      expect(spans.map((span) => span.text).join(" ")).toMatch(/urgent/i);

      const answer = await askRecording(
        scenes,
        "What did the second scene say?",
        model,
      );
      console.info(answer);
      expect(answer).toMatch(/printer request is urgent/i);
      expect(answer).toMatch(/0:0[3-5]/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
