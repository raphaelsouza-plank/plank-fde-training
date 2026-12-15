import { describe, expect, it } from "vitest";

import { idleVoice, next, type Voice, type VoiceEvent } from "./voice-model";

/** The call after each event in turn, from `voice`. */
function run(voice: Voice, events: VoiceEvent[]): Voice {
  return events.reduce(next, voice);
}

describe("the voice model", () => {
  it("runs a full turn: listening, the caller's words, thinking, the reply, speaking, then listening again", () => {
    const listening = next(idleVoice, { type: "start" });
    expect(listening).toEqual({ state: "listening", turns: [], interim: "" });

    const hearing = next(listening, {
      type: "heard",
      text: "How many days",
      final: false,
    });
    expect(hearing).toEqual({
      state: "listening",
      turns: [],
      interim: "How many days",
    });

    const thinking = next(hearing, {
      type: "heard",
      text: "How many days off do I get?",
      final: true,
    });
    expect(thinking).toEqual({
      state: "thinking",
      turns: [{ speaker: "caller", text: "How many days off do I get?" }],
      interim: "",
    });

    const speaking = next(thinking, {
      type: "reply",
      text: "You get 25 days a year.",
    });
    expect(speaking).toEqual({
      state: "speaking",
      turns: [
        { speaker: "caller", text: "How many days off do I get?" },
        { speaker: "workbot", text: "You get 25 days a year." },
      ],
      interim: "",
    });

    expect(next(speaking, { type: "spoken" })).toEqual({
      ...speaking,
      state: "listening",
    });
  });

  it("hands the turn back to the caller who talks over WorkBot: speaking becomes listening with their words as the interim text", () => {
    const turns = [
      { speaker: "caller" as const, text: "What is the refund limit?" },
      { speaker: "workbot" as const, text: "Refunds are limited to $200…" },
    ];
    const speaking: Voice = { state: "speaking", turns, interim: "" };

    const interrupted = next(speaking, {
      type: "heard",
      text: "Wait, for software",
      final: false,
    });

    expect(interrupted).toEqual({
      state: "listening",
      turns,
      interim: "Wait, for software",
    });
    // The synthesizer reports the cut-off reply as spoken; the caller keeps the turn.
    expect(next(interrupted, { type: "spoken" })).toBe(interrupted);
  });

  it("ignores words heard while idle or thinking, and events that don't apply, and clears the interim text on stop", () => {
    const heard: VoiceEvent = { type: "heard", text: "Hello", final: true };

    expect(next(idleVoice, heard)).toBe(idleVoice);
    expect(next(idleVoice, { type: "reply", text: "Hi" })).toBe(idleVoice);
    expect(next(idleVoice, { type: "spoken" })).toBe(idleVoice);
    expect(next(idleVoice, { type: "stop" })).toBe(idleVoice);

    const thinking = run(idleVoice, [{ type: "start" }, heard]);
    expect(thinking.state).toBe("thinking");
    expect(
      next(thinking, { type: "heard", text: "Are you there?", final: true }),
    ).toBe(thinking);
    expect(
      next(thinking, { type: "heard", text: "Are you", final: false }),
    ).toBe(thinking);
    expect(next(thinking, { type: "start" })).toBe(thinking);
    expect(next(thinking, { type: "spoken" })).toBe(thinking);

    const listening = run(idleVoice, [
      { type: "start" },
      { type: "heard", text: "Half a sentence", final: false },
    ]);
    expect(next(listening, { type: "reply", text: "Hi" })).toBe(listening);
    expect(next(listening, { type: "stop" })).toEqual({
      state: "idle",
      turns: [],
      interim: "",
    });
  });
});
