// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RecordingQuestion } from "./recording-question";
import { RecordingUpload } from "./recording-upload";

// The Server Actions are tested in actions.test.ts; here only what the forms do with them.
const actions = vi.hoisted(() => ({
  attachRecording: vi.fn(),
  askAboutRecording: vi.fn(),
}));
vi.mock("./actions", () => actions);

beforeEach(() => {
  actions.attachRecording.mockReset();
  actions.askAboutRecording.mockReset();
});

afterEach(() => {
  cleanup();
});

const REQUEST_ID = "7d8f2c1a-0000-4000-8000-000000000001";

describe("RecordingUpload", () => {
  it("submits as soon as a file is chosen, showing Reading the recording… until the action ends", async () => {
    let finish!: (state: { error: string | null }) => void;
    actions.attachRecording.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<RecordingUpload requestId={REQUEST_ID} />);
    const file = new File(["video"], "walk.mp4", { type: "video/mp4" });

    await user.upload(screen.getByLabelText("Recording"), file);

    const busy = await screen.findByRole("button", {
      name: "Reading the recording…",
    });
    expect(busy).toHaveProperty("disabled", true);
    expect(actions.attachRecording).toHaveBeenCalledOnce();
    const [id, , form] = actions.attachRecording.mock.calls[0]!;
    expect(id).toBe(REQUEST_ID);
    // jsdom's FormData doesn't read a file set by user.upload, so check the input's.
    expect((form as FormData).has("recording")).toBe(true);
    expect(
      screen.getByLabelText<HTMLInputElement>("Recording").files?.[0]?.name,
    ).toBe("walk.mp4");

    await act(async () =>
      finish({
        error: "Recordings can't be read on this server: it has no ffmpeg.",
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toContain(
      "it has no ffmpeg",
    );
    expect(
      screen.getByRole("button", { name: "Attach a recording" }),
    ).toHaveProperty("disabled", false);
  });

  it("opens the file picker from the button, and accepts only videos", async () => {
    const user = userEvent.setup();
    render(<RecordingUpload requestId={REQUEST_ID} />);
    const input = screen.getByLabelText<HTMLInputElement>("Recording");
    const click = vi.spyOn(input, "click");

    await user.click(
      screen.getByRole("button", { name: "Attach a recording" }),
    );

    expect(click).toHaveBeenCalledOnce();
    expect(input.accept).toBe("video/*");
    expect(actions.attachRecording).not.toHaveBeenCalled();
  });
});

describe("RecordingQuestion", () => {
  it("asks the question and shows it with the answer", async () => {
    actions.askAboutRecording.mockResolvedValue({
      question: "What did the second scene say?",
      answer: 'It said "Open the report", at 0:04.',
      error: null,
    });
    const user = userEvent.setup();
    render(<RecordingQuestion recordingId={REQUEST_ID} />);

    await user.type(
      screen.getByLabelText("Ask about this recording"),
      "What did the second scene say?",
    );
    await user.click(screen.getByRole("button", { name: "Ask" }));

    expect(
      await screen.findByText('It said "Open the report", at 0:04.'),
    ).toBeTruthy();
    expect(screen.getByText("What did the second scene say?")).toBeTruthy();
    const [id, , form] = actions.askAboutRecording.mock.calls[0]!;
    expect(id).toBe(REQUEST_ID);
    expect((form as FormData).get("question")).toBe(
      "What did the second scene say?",
    );
  });
});
