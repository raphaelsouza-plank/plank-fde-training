"use client";

import Link from "next/link";
import {
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { accessKeyHeaders, saveAccessKey } from "@/lib/access-key";
import {
  PRIORITY_LABELS,
  requestsHref,
  type Priority,
  type Team,
} from "@/lib/request-model";
import { cn } from "@/lib/utils";
import { idleVoice, next, type VoiceState } from "@/lib/voice-model";

/** Hears the caller: `on` gets the latest result's text and whether it is final. */
export type Listener = {
  start(on: (text: string, final: boolean) => void, denied?: () => void): void;
  stop(): void;
};

/** Reads a line aloud: `speak` resolves once it has finished, or was cut off. */
export type Speaker = {
  speak(text: string): Promise<void>;
  stop(): void;
};

/** The part of the browser's SpeechRecognition the listener uses. */
type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult:
    | ((event: {
        results: ArrayLike<
          ArrayLike<{ transcript: string }> & { isFinal: boolean }
        >;
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};

/** The browser's speech recognizer, Chrome's prefixed one included, or null. */
function recognizer(): (new () => Recognition) | null {
  if (typeof window === "undefined") return null;
  const speech = window as unknown as {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return speech.SpeechRecognition ?? speech.webkitSpeechRecognition ?? null;
}

/**
 * A listener over the browser's speech recognizer, or null when there is none (Firefox,
 * Safari without it). It listens continuously with interim results, and starts again
 * each time the recognizer ends (Chrome ends it after a pause) until `stop`. A refused
 * microphone calls `denied` and stops it.
 */
export function webSpeechListener(): Listener | null {
  const Recognizer = recognizer();
  if (!Recognizer) return null;
  let active: Recognition | null = null;
  return {
    start(on, denied) {
      active?.abort();
      const recognition = new Recognizer();
      active = recognition;
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || "en-US";
      recognition.onresult = (event) => {
        const latest = event.results[event.results.length - 1];
        if (latest?.[0]) on(latest[0].transcript, latest.isFinal);
      };
      recognition.onerror = (event) => {
        if (
          event.error === "not-allowed" ||
          event.error === "service-not-allowed"
        ) {
          active = null;
          denied?.();
        }
      };
      recognition.onend = () => {
        if (active !== recognition) return;
        try {
          recognition.start();
        } catch {
          active = null;
        }
      };
      recognition.start();
    },
    stop() {
      const recognition = active;
      active = null;
      recognition?.abort();
    },
  };
}

/** Milliseconds of speech per character, and the grace added to every line. */
export const SPEECH_MS_PER_CHARACTER = 90;
export const SPEECH_GRACE_MS = 3_000;

/** How long a line may take to read aloud before `speak` stops waiting for its end. */
export function speechTimeout(text: string): number {
  return SPEECH_GRACE_MS + text.length * SPEECH_MS_PER_CHARACTER;
}

/**
 * A speaker over the browser's speech synthesis, or null when there is none. `speak`
 * resolves on the utterance's end or error event (`stop` cancels it, which fires error),
 * or after `speechTimeout(text)`, since Chrome doesn't always fire end.
 */
export function webSpeechSpeaker(): Speaker | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return null;
  }
  const synthesis = window.speechSynthesis;
  return {
    speak(text) {
      return new Promise((resolve) => {
        const utterance = new SpeechSynthesisUtterance(text);
        const timer = setTimeout(finish, speechTimeout(text));
        function finish() {
          clearTimeout(timer);
          resolve();
        }
        utterance.onend = finish;
        utterance.onerror = finish;
        synthesis.speak(utterance);
      });
    },
    stop() {
      synthesis.cancel();
    },
  };
}

/** The browser's speech services: the listener and the speaker, each null without it. */
export type Speech = { listener: Listener | null; speaker: Speaker | null };

/** The request a call filed, as /api/voice returns it. */
type Filed = { id: string; title: string; team: Team; priority: Priority };

/** What /api/voice answers. */
type Answer = { say: string; done: boolean; request: Filed | null };

const STATUS: Record<VoiceState, string> = {
  idle: "Not in a call",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
};

const WAVE_BARS = [0, 150, 300, 450, 600, 450, 300, 150, 0];

function subscribeNever() {
  return () => {};
}

/**
 * The voice line on /voice: a call with WorkBot that files a request. The reducer in
 * `src/lib/voice-model.ts` holds the call; this component is the only place that touches
 * the microphone, the speech recognizer and the speech synthesizer. When the call enters
 * thinking it posts the turns to /api/voice; when it enters speaking it reads the last
 * line aloud, and leaving speaking early (the caller cut in) cancels it. Once a request
 * is filed it stops listening, reads the filing line and ends the call, since another
 * turn would file a second request. Without a speech recognizer, or with the microphone
 * refused, a text field feeds the same reducer. `speech` replaces the browser's
 * services, as tests do; the access key, asked for on a 401, is the chat's.
 */
export function VoiceLine({
  speech,
  assistant,
  teamLabels,
}: {
  speech?: Speech;
  /** The assistant's name, from the served customer's file. */
  assistant: string;
  /** How each of the customer's teams reads. */
  teamLabels: Record<Team, string>;
}) {
  const [voice, dispatch] = useReducer(next, idleVoice);
  const browserListens = useSyncExternalStore(
    subscribeNever,
    () => recognizer() !== null,
    () => false,
  );
  const [denied, setDenied] = useState(false);
  const [filed, setFiled] = useState<Filed | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [needsKey, setNeedsKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [typed, setTyped] = useState("");
  const services = useRef<Speech | null>(null);
  // The request number of the filing reply: once it is spoken, the call ends.
  const lastRequest = useRef<number | null>(null);
  // Counts the calls started, so a late answer from an earlier call can't touch this one.
  const calls = useRef(0);

  const canListen = speech ? speech.listener !== null : browserListens;
  const typing = !canListen || denied;

  function silence() {
    services.current?.listener?.stop();
    services.current?.speaker?.stop();
  }

  function startCall() {
    setFiled(null);
    setMessage(null);
    lastRequest.current = null;
    calls.current += 1;
    services.current ??= speech ?? {
      listener: webSpeechListener(),
      speaker: webSpeechSpeaker(),
    };
    dispatch({ type: "start" });
    if (!typing) {
      services.current.listener?.start(
        (text, final) => dispatch({ type: "heard", text, final }),
        () => setDenied(true),
      );
    }
  }

  function endCall() {
    silence();
    setNeedsKey(false);
    dispatch({ type: "stop" });
  }

  // Thinking: post the turns, then hand WorkBot's line to the reducer. The request isn't
  // aborted when the call ends meanwhile: the server may already be filing, and a request
  // it files still shows its card.
  useEffect(() => {
    if (voice.state !== "thinking") return;
    let current = true;
    const call = calls.current;
    const request = voice.request;

    function fail(text: string) {
      setMessage(text);
      services.current?.listener?.stop();
      dispatch({ type: "stop" });
    }

    void (async () => {
      let answer: Answer;
      try {
        const response = await fetch("/api/voice", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...accessKeyHeaders(),
          },
          body: JSON.stringify({ turns: voice.turns }),
        });
        if (response.status === 401) {
          if (current) setNeedsKey(true);
          return;
        }
        if (!response.ok) {
          if (!current) return;
          fail(
            response.status === 429
              ? `You reached the hourly limit for ${assistant}. Try again later.`
              : `${assistant} couldn't answer. The call ended; start it again to retry.`,
          );
          return;
        }
        answer = (await response.json()) as Answer;
      } catch {
        if (current) fail(`${assistant} couldn't be reached. The call ended.`);
        return;
      }
      if (answer.request && call === calls.current) setFiled(answer.request);
      if (!current) return;
      if (answer.done) {
        lastRequest.current = request;
        services.current?.listener?.stop();
      }
      dispatch({ type: "reply", text: answer.say, request });
    })();

    return () => {
      current = false;
    };
  }, [voice.state, voice.request, voice.turns, attempt, assistant]);

  // Speaking: read the last line aloud. Leaving speaking early cancels it, and the
  // cut-off utterance's error, which resolves speak, finds `current` false.
  useEffect(() => {
    if (voice.state !== "speaking") return;
    let current = true;
    const request = voice.request;
    const speaker = services.current?.speaker;
    const spoken = speaker
      ? speaker.speak(voice.turns.at(-1)?.text ?? "")
      : Promise.resolve();
    void spoken.then(() => {
      if (!current) return;
      if (lastRequest.current === request) {
        services.current?.listener?.stop();
        dispatch({ type: "stop" });
      } else {
        dispatch({ type: "spoken", request });
      }
    });
    return () => {
      current = false;
      speaker?.stop();
    };
  }, [voice.state, voice.request, voice.turns]);

  // Leaving the page ends the call.
  useEffect(
    () => () => {
      services.current?.listener?.stop();
      services.current?.speaker?.stop();
    },
    [],
  );

  function onType(event: FormEvent) {
    event.preventDefault();
    const text = typed.trim();
    if (!text || voice.state !== "listening") return;
    setTyped("");
    dispatch({ type: "heard", text, final: true });
  }

  function onSaveKey(event: FormEvent) {
    event.preventDefault();
    const key = keyDraft.trim();
    if (!key) return;
    saveAccessKey(key);
    setKeyDraft("");
    setNeedsKey(false);
    setAttempt((count) => count + 1);
  }

  const inCall = voice.state !== "idle";
  const moving = voice.state === "listening" || voice.state === "speaking";
  const status = !inCall && filed ? "Call ended" : STATUS[voice.state];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-4">
        {inCall ? (
          <Button type="button" variant="outline" onClick={endCall}>
            End the call
          </Button>
        ) : (
          <Button type="button" onClick={startCall}>
            Start the call
          </Button>
        )}
        <Badge
          role="status"
          variant={moving ? "default" : "secondary"}
          data-state={voice.state}
        >
          {status}
        </Badge>
        <div
          aria-hidden="true"
          data-moving={moving}
          className="flex h-8 items-center gap-1"
        >
          {WAVE_BARS.map((delay, index) => (
            <span
              key={index}
              className={cn(
                "h-full w-1 origin-center scale-y-[0.3] rounded-full bg-primary/70",
                moving && "motion-safe:animate-voice-wave",
                !moving && "bg-muted-foreground/30",
              )}
              style={{ animationDelay: `${delay}ms` }}
            />
          ))}
        </div>
      </div>

      {typing && inCall ? (
        <p className="text-sm text-muted-foreground">
          {denied
            ? "The microphone is off, so type what you would say."
            : "This browser can't listen, so type what you would say."}
        </p>
      ) : null}

      <ol aria-label="Transcript" className="flex flex-col gap-2">
        {voice.turns.map((turn, index) => (
          <li
            key={index}
            className={cn(
              "max-w-[80%] rounded-2xl px-4 py-2 text-sm",
              turn.speaker === "caller"
                ? "self-end bg-primary text-primary-foreground"
                : "self-start bg-muted",
            )}
          >
            <span className="sr-only">
              {turn.speaker === "caller" ? "You: " : `${assistant}: `}
            </span>
            {turn.text}
          </li>
        ))}
        {voice.interim ? (
          <li className="max-w-[80%] self-end rounded-2xl bg-primary/60 px-4 py-2 text-sm text-primary-foreground italic">
            <span className="sr-only">You, so far: </span>
            {voice.interim}
          </li>
        ) : null}
      </ol>

      {typing && inCall ? (
        <form onSubmit={onType} className="flex gap-2">
          <Input
            aria-label="What you would say"
            placeholder={
              voice.state === "listening"
                ? "Say what happened"
                : `Wait for ${assistant}`
            }
            value={typed}
            disabled={voice.state !== "listening"}
            onChange={(event) => setTyped(event.target.value)}
          />
          <Button type="submit" disabled={voice.state !== "listening"}>
            Send
          </Button>
        </form>
      ) : null}

      {needsKey ? (
        <form onSubmit={onSaveKey} className="flex flex-col gap-2">
          <label htmlFor="voice-key" className="text-sm font-medium">
            The voice line needs the chat&apos;s access key.
          </label>
          <div className="flex gap-2">
            <Input
              id="voice-key"
              type="password"
              autoComplete="off"
              value={keyDraft}
              onChange={(event) => setKeyDraft(event.target.value)}
            />
            <Button type="submit">Save key</Button>
          </div>
        </form>
      ) : null}

      {message ? (
        <p role="alert" className="text-sm text-destructive">
          {message}
        </p>
      ) : null}

      {filed ? (
        <Card>
          <CardHeader>
            <CardTitle>Request filed</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            <p className="font-medium">{filed.title}</p>
            <p className="text-muted-foreground">
              {teamLabels[filed.team]} · {PRIORITY_LABELS[filed.priority]}{" "}
              priority
            </p>
            <Link
              href={requestsHref({ team: filed.team })}
              className="text-primary underline-offset-4 hover:underline"
            >
              See it with the {teamLabels[filed.team]} team&apos;s requests
            </Link>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
