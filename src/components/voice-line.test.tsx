// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ACCESS_KEY_STORAGE } from "@/lib/access-key";
import { TEAM_LABELS } from "@/lib/requests";

import {
  speechTimeout,
  VoiceLine,
  webSpeechListener,
  webSpeechSpeaker,
  type Listener,
  type Speaker,
} from "./voice-line";

const QUESTION = "Which printer is it, and is anything waiting on it?";
const FILED = {
  id: "7d8f2c1a-0000-4000-8000-000000000001",
  title: "Second-floor label printer jams on every sheet",
  details: "The label printer jams on every sheet.",
  team: "operations",
  priority: "high",
  status: "open",
  createdAt: "2026-12-15T12:00:00.000Z",
};
const FILING = `I've filed "${FILED.title}" for the Operations team. Thanks for calling.`;

/** A fake /api/voice that answers each call with the next of `replies`. */
function fakeApi(...replies: { status: number; body: unknown }[]) {
  const queue = [...replies];
  const fetch = vi.fn(async () => {
    const reply = queue.shift()!;
    return Response.json(reply.body, { status: reply.status });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/** The turns each request to /api/voice sent, and its Authorization header. */
function sent(fetch: ReturnType<typeof vi.fn>) {
  return fetch.mock.calls.map((call) => {
    const init = (call as unknown[])[1] as RequestInit;
    return {
      turns: (JSON.parse(String(init.body)) as { turns: unknown[] }).turns,
      authorization: new Headers(init.headers).get("Authorization"),
    };
  });
}

/** A fake listener the test drives: `hear` plays what the recognizer would report. */
function fakeListener() {
  let on: ((text: string, final: boolean) => void) | null = null;
  let denied: (() => void) | undefined;
  const listener: Listener = {
    start: vi.fn((callback, onDenied) => {
      on = callback;
      denied = onDenied;
    }),
    stop: vi.fn(() => {
      on = null;
    }),
  };
  return {
    listener,
    hear(text: string, final: boolean) {
      act(() => on?.(text, final));
    },
    deny() {
      act(() => denied?.());
    },
  };
}

/** A fake speaker whose lines end when the test says so, or when it is stopped. */
function fakeSpeaker() {
  const pending: (() => void)[] = [];
  const speaker: Speaker = {
    speak: vi.fn(
      () =>
        new Promise<void>((resolve) => {
          pending.push(resolve);
        }),
    ),
    stop: vi.fn(() => {
      // Like speechSynthesis.cancel(): the cut-off utterance's error resolves speak.
      pending.splice(0).forEach((resolve) => resolve());
    }),
  };
  return {
    speaker,
    async finish() {
      await act(async () => {
        pending.splice(0).forEach((resolve) => resolve());
      });
    },
  };
}

function status() {
  return screen.getByRole("status").textContent;
}

beforeEach(() => {
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("VoiceLine", () => {
  it("renders the idle line on the server: Start the call, not in a call, an empty transcript", () => {
    const html = renderToStaticMarkup(
      <VoiceLine assistant="WorkBot" teamLabels={TEAM_LABELS} />,
    );

    expect(html).toContain("Start the call");
    expect(html).toContain("Not in a call");
    expect(html).toContain('aria-label="Transcript"');
    expect(html).not.toContain("What you would say");
  });

  it("without speech services, has the whole conversation by typing: a question, then the filed request's card, and the call ends", async () => {
    const fetch = fakeApi(
      { status: 200, body: { say: QUESTION, done: false, request: null } },
      { status: 201, body: { say: FILING, done: true, request: FILED } },
    );
    const user = userEvent.setup();
    render(
      <VoiceLine
        assistant="WorkBot"
        teamLabels={TEAM_LABELS}
        speech={{ listener: null, speaker: null }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start the call" }));
    expect(status()).toBe("Listening");
    expect(screen.getByText(/This browser can't listen/)).toBeTruthy();

    await user.type(
      screen.getByLabelText("What you would say"),
      "The label printer keeps jamming.{Enter}",
    );
    await screen.findByText(QUESTION);
    await waitFor(() => expect(status()).toBe("Listening"));

    await user.type(
      screen.getByLabelText("What you would say"),
      "The one by the shipping desk, 40 orders at 4pm.{Enter}",
    );
    await screen.findByText("Request filed");

    expect(screen.getByText(FILED.title)).toBeTruthy();
    expect(screen.getByText(/Operations · High priority/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: /Operations team's requests/ }),
    ).toHaveProperty("href", "http://localhost:3000/requests?team=operations");
    expect(screen.getByText(FILING)).toBeTruthy();
    await waitFor(() => expect(status()).toBe("Call ended"));
    expect(screen.getByRole("button", { name: "Start the call" })).toBeTruthy();
    expect(screen.queryByLabelText("What you would say")).toBeNull();

    expect(sent(fetch).map((request) => request.turns)).toEqual([
      [{ speaker: "caller", text: "The label printer keeps jamming." }],
      [
        { speaker: "caller", text: "The label printer keeps jamming." },
        { speaker: "workbot", text: QUESTION },
        {
          speaker: "caller",
          text: "The one by the shipping desk, 40 orders at 4pm.",
        },
      ],
    ]);
  });

  it("speaks WorkBot's line, and stops it when the caller cuts in; the cut-off line's end changes nothing", async () => {
    fakeApi({
      status: 200,
      body: { say: QUESTION, done: false, request: null },
    });
    const { listener, hear } = fakeListener();
    const { speaker } = fakeSpeaker();
    const user = userEvent.setup();
    render(
      <VoiceLine
        assistant="WorkBot"
        teamLabels={TEAM_LABELS}
        speech={{ listener, speaker }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start the call" }));
    expect(listener.start).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("What you would say")).toBeNull();

    hear("The label printer", false);
    expect(screen.getByText("The label printer").className).toContain("italic");
    hear("The label printer keeps jamming.", true);
    await waitFor(() => expect(status()).toBe("Speaking"));
    // speak starts in an effect after "Speaking" renders, so wait for the call too.
    await waitFor(() =>
      expect(speaker.speak).toHaveBeenCalledExactlyOnceWith(QUESTION),
    );

    hear("Wait, it's the one", false);
    await waitFor(() => expect(status()).toBe("Listening"));
    expect(speaker.stop).toHaveBeenCalled();
    // speak resolved when the speech was cancelled; the caller keeps the turn.
    await act(async () => {});
    expect(status()).toBe("Listening");
    expect(screen.getByText("Wait, it's the one")).toBeTruthy();
  });

  it("stops listening once the request is filed, reads the filing line and ends the call", async () => {
    fakeApi({
      status: 201,
      body: { say: FILING, done: true, request: FILED },
    });
    const { listener, hear } = fakeListener();
    const { speaker, finish } = fakeSpeaker();
    const user = userEvent.setup();
    render(
      <VoiceLine
        assistant="WorkBot"
        teamLabels={TEAM_LABELS}
        speech={{ listener, speaker }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start the call" }));
    hear("The shipping desk label printer jams, 40 orders at 4pm.", true);
    await waitFor(() => expect(status()).toBe("Speaking"));
    expect(listener.stop).toHaveBeenCalled();
    await waitFor(() =>
      expect(speaker.speak).toHaveBeenCalledExactlyOnceWith(FILING),
    );

    await finish();
    expect(status()).toBe("Call ended");
    expect(screen.getByText("Request filed")).toBeTruthy();
  });

  it("still shows the filed request's card when the call is ended while the filing turn is in flight", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      ),
    );
    const user = userEvent.setup();
    render(
      <VoiceLine
        assistant="WorkBot"
        teamLabels={TEAM_LABELS}
        speech={{ listener: null, speaker: null }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start the call" }));
    await user.type(
      screen.getByLabelText("What you would say"),
      "The shipping desk label printer jams, 40 orders at 4pm.{Enter}",
    );
    await waitFor(() => expect(status()).toBe("Thinking"));
    await user.click(screen.getByRole("button", { name: "End the call" }));
    expect(status()).toBe("Not in a call");

    await act(async () => {
      answer(
        Response.json(
          { say: FILING, done: true, request: FILED },
          { status: 201 },
        ),
      );
    });

    expect(await screen.findByText("Request filed")).toBeTruthy();
    expect(status()).toBe("Call ended");
    // The call stays ended: the late line isn't spoken or added to the transcript.
    expect(screen.queryByText(FILING)).toBeNull();
  });

  it("switches to typing when the microphone is refused", async () => {
    const { listener, deny } = fakeListener();
    const user = userEvent.setup();
    render(
      <VoiceLine
        assistant="WorkBot"
        teamLabels={TEAM_LABELS}
        speech={{ listener, speaker: null }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start the call" }));
    deny();

    expect(screen.getByText(/The microphone is off/)).toBeTruthy();
    expect(screen.getByLabelText("What you would say")).toBeTruthy();
  });

  it("asks for the access key on a 401, then sends the turn again with it", async () => {
    const fetch = fakeApi(
      { status: 401, body: { error: "Send the key.", issues: [] } },
      { status: 200, body: { say: QUESTION, done: false, request: null } },
    );
    const user = userEvent.setup();
    render(
      <VoiceLine
        assistant="WorkBot"
        teamLabels={TEAM_LABELS}
        speech={{ listener: null, speaker: null }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start the call" }));
    await user.type(
      screen.getByLabelText("What you would say"),
      "The label printer keeps jamming.{Enter}",
    );
    await user.type(
      await screen.findByLabelText(/needs the chat's access key/),
      "s3cret{Enter}",
    );

    await screen.findByText(QUESTION);
    expect(sessionStorage.getItem(ACCESS_KEY_STORAGE)).toBe("s3cret");
    expect(sent(fetch).map((request) => request.authorization)).toEqual([
      null,
      "Bearer s3cret",
    ]);
  });

  it("ends the call with a message when WorkBot can't answer", async () => {
    fakeApi({ status: 503, body: { error: "Down.", issues: [] } });
    const user = userEvent.setup();
    render(
      <VoiceLine
        assistant="WorkBot"
        teamLabels={TEAM_LABELS}
        speech={{ listener: null, speaker: null }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start the call" }));
    await user.type(
      screen.getByLabelText("What you would say"),
      "The label printer keeps jamming.{Enter}",
    );

    expect((await screen.findByRole("alert")).textContent).toContain(
      "WorkBot couldn't answer",
    );
    expect(status()).toBe("Not in a call");
  });
});

describe("webSpeechSpeaker", () => {
  /** A fake speechSynthesis that keeps each utterance it is given. */
  function fakeSynthesis() {
    const utterances: {
      text: string;
      onend?: () => void;
      onerror?: () => void;
    }[] = [];
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        onend?: () => void;
        onerror?: () => void;
        constructor(readonly text: string) {}
      },
    );
    const synthesis = {
      speak: vi.fn((utterance: (typeof utterances)[number]) =>
        utterances.push(utterance),
      ),
      cancel: vi.fn(() => utterances.forEach((u) => u.onerror?.())),
    };
    vi.stubGlobal("speechSynthesis", synthesis);
    return { synthesis, utterances };
  }

  it("resolves speak on the utterance's end, and on the error a cancel fires", async () => {
    const { synthesis, utterances } = fakeSynthesis();
    const speaker = webSpeechSpeaker()!;

    const first = speaker.speak("Hello there.");
    utterances[0]!.onend?.();
    await expect(first).resolves.toBeUndefined();

    const second = speaker.speak("A line that is cut off.");
    speaker.stop();
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    await expect(second).resolves.toBeUndefined();
  });

  it("resolves speak after a time sized to the text when end never comes", async () => {
    fakeSynthesis();
    vi.useFakeTimers();
    const speaker = webSpeechSpeaker()!;
    const text = "Which printer is it?";
    let done = false;
    void speaker.speak(text).then(() => {
      done = true;
    });

    await vi.advanceTimersByTimeAsync(speechTimeout(text) - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(speechTimeout(text)).toBeGreaterThan(speechTimeout("Hi."));
  });
});

describe("webSpeechListener", () => {
  /** A fake recognizer class that keeps each instance the listener makes. */
  function fakeRecognizer() {
    const made: FakeRecognition[] = [];
    class FakeRecognition {
      continuous = false;
      interimResults = false;
      lang = "";
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      abort = vi.fn();
      constructor() {
        made.push(this);
      }
    }
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    return made;
  }

  /** A results list whose latest result is `text`. */
  function results(...texts: [string, boolean][]) {
    return {
      results: texts.map(([transcript, isFinal]) =>
        Object.assign([{ transcript }], { isFinal }),
      ),
    };
  }

  it("is null without a speech recognizer", () => {
    expect(webSpeechListener()).toBeNull();
  });

  it("passes on the latest result's text and whether it is final, continuously with interim results", () => {
    const made = fakeRecognizer();
    const on = vi.fn();
    webSpeechListener()!.start(on);

    const recognition = made[0]!;
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);
    expect(recognition.start).toHaveBeenCalledOnce();

    recognition.onresult?.(results(["The label", false]));
    recognition.onresult?.(
      results(["The label printer jams.", true], ["It", false]),
    );
    expect(on.mock.calls).toEqual([
      ["The label", false],
      ["It", false],
    ]);
  });

  it("starts again on end until the call stops, and reports a refused microphone", () => {
    const made = fakeRecognizer();
    const denied = vi.fn();
    const listener = webSpeechListener()!;
    listener.start(vi.fn(), denied);
    const recognition = made[0]!;

    recognition.onend?.();
    expect(recognition.start).toHaveBeenCalledTimes(2);

    listener.stop();
    expect(recognition.abort).toHaveBeenCalledOnce();
    recognition.onend?.();
    expect(recognition.start).toHaveBeenCalledTimes(2);

    listener.start(vi.fn(), denied);
    made[1]!.onerror?.({ error: "not-allowed" });
    expect(denied).toHaveBeenCalledOnce();
    made[1]!.onend?.();
    expect(made[1]!.start).toHaveBeenCalledOnce();
  });
});
