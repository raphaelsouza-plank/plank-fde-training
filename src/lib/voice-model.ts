/**
 * The voice call model: where a spoken conversation with WorkBot is, and the reducer
 * that moves it on one event at a time. It holds no browser objects, so the component
 * that uses it is the only place that touches the microphone, the speech recognizer and
 * the speech synthesizer: it turns what they report into events and acts on the state.
 */

/** idle: no call; listening: the caller's turn; thinking: waiting for the reply; speaking: WorkBot reads the reply aloud. */
export type VoiceState = "idle" | "listening" | "thinking" | "speaking";

/** One line of the conversation, from the caller or from WorkBot. */
export type Turn = { speaker: "caller" | "workbot"; text: string };

/**
 * A call: its state, the turns so far, and `interim`, the caller's words so far in the
 * turn being spoken (shown in italics). A final transcript or a stop clears it.
 */
export type Voice = { state: VoiceState; turns: Turn[]; interim: string };

/**
 * What can happen: the caller starts or stops the call, the recognizer hears words
 * (`final` once the recognizer has settled on them), the model's reply arrives, and the
 * synthesizer finishes reading it aloud.
 */
export type VoiceEvent =
  | { type: "start" }
  | { type: "stop" }
  | { type: "heard"; text: string; final: boolean }
  | { type: "reply"; text: string }
  | { type: "spoken" };

/** A call that hasn't started. */
export const idleVoice: Voice = { state: "idle", turns: [], interim: "" };

/**
 * The call after `event`. An event that doesn't apply in the current state returns the
 * same object, unchanged. Words heard while idle or thinking are ignored: while thinking
 * the model is already answering what the caller said, and a final transcript then would
 * start a second request in parallel.
 */
export function next(voice: Voice, event: VoiceEvent): Voice {
  switch (event.type) {
    case "start":
      return voice.state === "idle"
        ? { ...voice, state: "listening", interim: "" }
        : voice;
    case "stop":
      return voice.state === "idle"
        ? voice
        : { ...voice, state: "idle", interim: "" };
    case "heard":
      // The interruption: the caller talks over WorkBot, so the turn goes back to them.
      if (voice.state === "speaking") {
        return { ...voice, state: "listening", interim: event.text };
      }
      if (voice.state !== "listening") return voice;
      if (!event.final) return { ...voice, interim: event.text };
      return {
        state: "thinking",
        turns: [...voice.turns, { speaker: "caller", text: event.text }],
        interim: "",
      };
    case "reply":
      return voice.state === "thinking"
        ? {
            ...voice,
            state: "speaking",
            turns: [...voice.turns, { speaker: "workbot", text: event.text }],
          }
        : voice;
    case "spoken":
      return voice.state === "speaking"
        ? { ...voice, state: "listening" }
        : voice;
  }
}
