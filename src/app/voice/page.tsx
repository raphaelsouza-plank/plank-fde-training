import { VoiceLine } from "@/components/voice-line";
import { permits } from "@/lib/auth";
import { requireUser } from "@/lib/require-user";
import { pageMetadata } from "@/lib/metadata";
import { customer } from "@/lib/customer";
import { TEAM_LABELS } from "@/lib/requests";

export const metadata = pageMetadata({
  title: "Voice line",
  description: `Call ${customer.assistant}, say what went wrong, and it files the request for you.`,
  path: "/voice",
});

/**
 * The voice line. The call runs in the browser (the microphone, speech recognition and
 * synthesis), so the prerendered page holds the idle line and VoiceLine takes over.
 */
export default async function VoicePage() {
  const user = await requireUser("viewer");
  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Voice line</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Start the call and say what went wrong. {customer.assistant} asks at
        most 2 questions, then files the request. Talk over it to cut in. Best
        in Chrome; in other browsers, type instead.
      </p>
      {permits(user, "employee") ? (
        <div className="mt-6">
          <VoiceLine assistant={customer.assistant} teamLabels={TEAM_LABELS} />
        </div>
      ) : (
        <p className="mt-6 text-sm text-muted-foreground">
          The voice line files a request, which needs the employee role or
          above; you are signed in as a {user.role}.
        </p>
      )}
    </main>
  );
}
