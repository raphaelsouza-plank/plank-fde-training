import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium } from "playwright-core";

/** Seconds each scene stays on screen: ffmpeg's -framerate 1/3. */
export const SCENE_SECONDS = 3;

/** One scene as a page: its label in large type, on its own color. */
function scenePage(label: string, index: number): string {
  const colors = ["#1e3a8a", "#065f46", "#7c2d12", "#581c87"];
  const escaped = label
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html><html><body style="margin:0;display:grid;place-items:center;height:100vh;background:${colors[index % colors.length]};color:white;font:bold 64px system-ui,sans-serif;text-align:center"><p style="padding:0 48px">${escaped}</p></body></html>`;
}

/**
 * A recording of labeled scenes, for tests and checks of the video notes: Chrome (or
 * Playwright's Chromium) draws each label as a 1280×720 page and screenshots it, and
 * ffmpeg stitches the screenshots, each shown SCENE_SECONDS seconds (-framerate 1/3), so
 * 3 scenes make 9 seconds. ffmpeg is used only to stitch, since some
 * builds have no drawtext filter. Writes an H.264 MP4 to `file`.
 */
export async function sceneVideo(labels: string[], file: string) {
  const dir = mkdtempSync(join(tmpdir(), "workbot-scenes-"));
  try {
    let browser;
    try {
      browser = await chromium.launch({ channel: "chrome" });
    } catch {
      browser = await chromium.launch();
    }
    try {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 720 },
      });
      for (const [index, label] of labels.entries()) {
        await page.setContent(scenePage(label, index));
        await page.screenshot({ path: join(dir, `scene${index + 1}.png`) });
      }
    } finally {
      await browser.close();
    }
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-framerate",
      `1/${SCENE_SECONDS}`,
      "-i",
      join(dir, "scene%d.png"),
      "-r",
      "10",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      file,
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
