/**
 * Notes on a recording in the terminal: `pnpm video <file> [--every n] [--ask "<question>"]`.
 *
 * Cuts a frame every n seconds (2 by default, 90 frames at most) with ffmpeg, has
 * claude-haiku-5-5 describe them 8 a call, then prints the frame count, a timeline with
 * time spans and, with --ask, an answer from the notes with the time it is seen. Each
 * call spends ANTHROPIC_API_KEY credit: 90 frames are 12 image calls, plus 1 for the
 * timeline and 1 for the answer. Only the pictures are read; the audio isn't
 * transcribed. Needs ffmpeg and ffprobe (`brew install ffmpeg`).
 */
import { statSync } from "node:fs";
import { basename } from "node:path";
import { stderr, stdout } from "node:process";

import { createAnthropic } from "@ai-sdk/anthropic";
import { z } from "zod";

import { terminalText } from "../src/lib/chat-commands.ts";
import { config } from "../src/lib/config.ts";
import {
  askRecording,
  describeFrames,
  duration,
  extractFrames,
  formatSpan,
  FRAME_EVERY_SECONDS,
  MAX_FRAMES,
  summarize,
  VideoError,
} from "../src/lib/video.ts";

/** The model that looks: the small one, since every call sends up to 8 images. */
const VIDEO_MODEL = "claude-haiku-5-5";

const DIM = "\u001b[2m";
const UNDIM = "\u001b[22m";
const USAGE = 'Usage: pnpm video <file> [--every n] [--ask "<question>"]\n';

/** A regular file, not a directory, which ffmpeg can't read. */
const isFile = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const ArgsSchema = z.object({
  file: z
    .string()
    .min(1, "Give a recording.")
    .refine(isFile, {
      error: (issue) => `${String(issue.input)} isn't a file.`,
    }),
  rest: z
    .array(z.string())
    .max(0, 'Give one recording; a question goes after --ask "…".'),
  every: z.coerce.number().min(0.5).max(600).default(FRAME_EVERY_SECONDS),
  ask: z.string().trim().min(1).max(500).optional(),
});

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
}

const args = process.argv.slice(2);
const flagValues = new Set(
  ["--every", "--ask"]
    .map((name) => args.indexOf(name) + 1)
    .filter((at) => at > 0),
);
const [first = "", ...rest] = args.filter(
  (arg, index) => !arg.startsWith("--") && !flagValues.has(index),
);
const parsed = ArgsSchema.safeParse({
  file: first,
  rest,
  every: option(args, "--every"),
  ask: option(args, "--ask"),
});
if (!parsed.success) {
  stderr.write(
    `${USAGE}${parsed.error.issues.map((issue) => `  ${issue.path.join(".")}: ${issue.message}`).join("\n")}\n`,
  );
  process.exit(1);
}
if (!config.anthropicApiKey) {
  stderr.write("pnpm video needs ANTHROPIC_API_KEY in .env.local.\n");
  process.exit(1);
}

const { file, every, ask } = parsed.data;
// The model's words reach the terminal: cleaned like a chat reply, each line with a
// fresh filter, so an escape sequence left open in one can't hide the rest.
const clean = (text: string) => terminalText()(text);
const model = createAnthropic({ apiKey: config.anthropicApiKey })(VIDEO_MODEL);
try {
  const seconds = await duration(file);
  const frames = await extractFrames(file, { every, limit: MAX_FRAMES });
  stdout.write(
    `${basename(file)}: ${seconds === null ? "length unknown" : `${seconds.toFixed(1)} s`}, ${frames.length} frame${frames.length === 1 ? "" : "s"} (one every ${every} s${frames.length === MAX_FRAMES ? `, the first ${MAX_FRAMES}` : ""}), on ${VIDEO_MODEL}.\n`,
  );
  const scenes = await describeFrames(frames, model, {
    onBatch: (done) =>
      stderr.write(`${DIM}Described ${done} of ${frames.length}${UNDIM}\n`),
  });
  const spans = await summarize(scenes, model);
  stdout.write(`\nTimeline:\n`);
  for (const span of spans) stdout.write(`  ${clean(formatSpan(span))}\n`);
  if (ask) {
    const answer = await askRecording(scenes, ask, model);
    stdout.write(`\nQ: ${clean(ask)}\nA: ${clean(answer)}\n`);
  }
} catch (error) {
  if (!(error instanceof VideoError)) throw error;
  stderr.write(`${error.message}\n`);
  process.exit(1);
}
