import { Chat } from "@/components/chat";
import { pageMetadata } from "@/lib/metadata";

export const metadata = pageMetadata({
  title: "Chat",
  description:
    "Ask WorkBot about company policies, or for a calculation, and watch it work.",
  path: "/chat",
});

export default function ChatPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">Chat</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Ask WorkBot about company policies, or for a calculation.
      </p>
      <div className="mt-6">
        <Chat />
      </div>
    </main>
  );
}
