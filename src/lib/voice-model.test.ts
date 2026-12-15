import { describe, expect, it } from "vitest";

import { idleVoice, next, type Voice, type VoiceEvent } from "./voice-model";

/** The call after each event in turn, from `voice`. */
function run(voice: Voice, events: VoiceEvent[]): Voice {
  return events.reduce(next, voice);
}

describe("the voice model", () => {
  it("runs a full turn: listening, the caller's words, thinking, the reply, speaking, then listening again", () => {
    const listening = next(idleVoice, { type: "start" });
    expect(listening).toEqual({
      state: "listening",
      turns: [],
      interim: "",
      request: 0,
    });

    const hearing = next(listening, {
      type: "heard",
      text: "How many days",
      final: false,
    });
    expect(hearing).toEqual({ ...listening, interim: "How many days" });

    const thinking = next(hearing, {
      type: "heard",
      text: "How many days off do I get?",
      final: true,
    });
    expect(thinking).toEqual({
      state: "thinking",
      turns: [{ speaker: "caller", text: "How many days off do I get?" }],
      interim: "",
      request: 1,
    });

    const speaking = next(thinking, {
      type: "reply",
      text: "You get 25 days a year.",
      request: 1,
    });
    expect(speaking).toEqual({
      state: "speaking",
      turns: [
        { speaker: "caller", text: "How many days off do I get?" },
        { speaker: "workbot", text: "You get 25 days a year." },
      ],
      interim: "",
      request: 1,
    });

    expect(next(speaking, { type: "spoken", request: 1 })).toEqual({
      ...speaking,
      state: "listening",
    });
  });

  it("hands the turn back to the caller who talks over WorkBot: speaking becomes listening with their words as the interim text", () => {
    const turns = [
      { speaker: "caller" as const, text: "What is the refund limit?" },
      { speaker: "workbot" as const, text: "Refunds are limited to $200…" },
    ];
    const speaking: Voice = {
      state: "speaking",
      turns,
      interim: "",
      request: 1,
    };

    const interrupted = next(speaking, {
      type: "heard",
      text: "Wait, for software",
      final: false,
    });

    expect(interrupted).toEqual({
      state: "listening",
      turns,
      interim: "Wait, for software",
      request: 1,
    });
    // The synthesizer reports the cut-off reply as spoken; the caller keeps the turn.
    expect(next(interrupted, { type: "spoken", request: 1 })).toBe(interrupted);

    // A final transcript while speaking is an interruption too: the words wait as interim.
    expect(
      next(speaking, { type: "heard", text: "Stop", final: true }),
    ).toEqual({ state: "listening", turns, interim: "Stop", request: 1 });

    // The cut-off reply's late spoken can't end the next reply early.
    const nextReply = run(interrupted, [
      { type: "heard", text: "Wait, for software?", final: true },
      { type: "reply", text: "For software it is $100.", request: 2 },
    ]);
    expect(nextReply.state).toBe("speaking");
    expect(next(nextReply, { type: "spoken", request: 1 })).toBe(nextReply);
  });

  it("ignores words heard while idle or thinking, events that don't apply, empty final transcripts and stale replies, and stops from any state", () => {
    const heard: VoiceEvent = { type: "heard", text: "Hello", final: true };

    expect(next(idleVoice, heard)).toBe(idleVoice);
    expect(next(idleVoice, { type: "reply", text: "Hi", request: 0 })).toBe(
      idleVoice,
    );
    expect(next(idleVoice, { type: "spoken", request: 0 })).toBe(idleVoice);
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
    expect(next(thinking, { type: "spoken", request: 1 })).toBe(thinking);
    // A reply to an earlier request isn't this turn's answer.
    expect(next(thinking, { type: "reply", text: "Old", request: 0 })).toBe(
      thinking,
    );

    const listening = run(idleVoice, [
      { type: "start" },
      { type: "heard", text: "Half a sentence", final: false },
    ]);
    expect(next(listening, { type: "reply", text: "Hi", request: 0 })).toBe(
      listening,
    );
    // A final transcript with no words adds no turn and only clears the interim text.
    expect(next(listening, { type: "heard", text: "  ", final: true })).toEqual(
      { ...listening, interim: "" },
    );
    expect(next(listening, { type: "stop" })).toEqual({
      state: "idle",
      turns: [],
      interim: "",
      request: 0,
    });

    // Stop works from thinking and speaking too, and keeps the transcript to read.
    const stopped = next(thinking, { type: "stop" });
    expect(stopped).toEqual({ ...thinking, state: "idle" });
    const speaking = next(thinking, { type: "reply", text: "Hi", request: 1 });
    expect(next(speaking, { type: "stop" })).toEqual({
      ...speaking,
      state: "idle",
    });

    // A new call starts with no turns, and the stopped call's late reply doesn't land in it.
    const restarted = run(stopped, [{ type: "start" }, heard]);
    expect(restarted).toEqual({
      state: "thinking",
      turns: [{ speaker: "caller", text: "Hello" }],
      interim: "",
      request: 2,
    });
    expect(next(restarted, { type: "reply", text: "Late", request: 1 })).toBe(
      restarted,
    );
  });
});
