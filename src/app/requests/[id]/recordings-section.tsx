import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { type ListedRecording } from "@/lib/recordings";
import {
  clock,
  DESCRIBE_BATCH,
  formatSpan,
  FRAME_EVERY_SECONDS,
} from "@/lib/video";

import { RecordingQuestion } from "./recording-question";
import { customer } from "@/lib/customer";

/**
 * The longest stretch of a recording an attach reads: 80 frames, 2 seconds apart (2:40),
 * as many as one hour's turns pay for (attachRecording's MAX_ATTACH_FRAMES).
 */
const READ_SECONDS =
  DESCRIBE_BATCH * CHAT_REQUESTS_PER_HOUR * FRAME_EVERY_SECONDS;

const DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "UTC",
});

/**
 * The recordings attached to a request, on its page: each one's name, length ("Length
 * unknown" when the file doesn't state it), when WorkBot read it, a note when it ran past
 * what an attach reads, its timeline and a question box. Nothing when there are none.
 */
export function RecordingsSection({
  recordings,
}: {
  recordings: ListedRecording[];
}) {
  if (recordings.length === 0) return null;
  return (
    <ul className="mt-4 flex flex-col gap-6">
      {recordings.map((recording) => (
        <li
          key={recording.id}
          className="flex flex-col gap-3 rounded-lg border border-border p-4"
        >
          <div>
            <p className="font-medium break-words">{recording.name}</p>
            <p className="text-sm text-muted-foreground">
              {recording.seconds === null
                ? "Length unknown"
                : clock(recording.seconds)}{" "}
              · read{" "}
              <time dateTime={recording.createdAt.toISOString()}>
                {DATE_FORMAT.format(recording.createdAt)} UTC
              </time>
            </p>
          </div>
          {recording.seconds !== null && recording.seconds > READ_SECONDS ? (
            <p className="text-sm text-muted-foreground">
              {customer.assistant} read only the first {clock(READ_SECONDS)}.
            </p>
          ) : null}
          <ol aria-label="Timeline" className="flex flex-col gap-1 text-sm">
            {recording.summary.map((span, index) => (
              <li key={index} className="font-mono text-xs leading-5">
                {formatSpan(span)}
              </li>
            ))}
          </ol>
          <RecordingQuestion recordingId={recording.id} />
        </li>
      ))}
    </ul>
  );
}
