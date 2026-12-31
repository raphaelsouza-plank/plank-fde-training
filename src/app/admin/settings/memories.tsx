import { Button } from "@/components/ui/button";
import {
  listMemories,
  MEMORY_KINDS,
  memoryOwner,
  type Memory,
} from "@/lib/memory";
import { currentUser } from "@/lib/require-user";

import { forgetAllMemories, forgetMemory } from "./actions";
import { customer } from "@/lib/customer";

/** How each kind of memory is headed on the page. */
const KIND_LABEL: Record<Memory["kind"], string> = {
  identity: "About you",
  work: "Your work",
  preference: "Your preferences",
  other: "Other",
};

/**
 * What the chat remembers about the signed-in person, grouped by kind, with a Forget button per
 * memory and one to forget them all. It reads who is signed in, so it renders per
 * request, inside the page's Suspense boundary. The buttons are forms that call Server
 * Functions, so they work without JavaScript, and show only for an admin, whom the
 * actions require.
 */
export async function MemorySettings({ canForget }: { canForget: boolean }) {
  const owner = memoryOwner(await currentUser(), undefined);
  // Every memory, not just the chat's newest 50, so each one can be seen and forgotten.
  const memories = owner ? await listMemories(owner, { limit: null }) : [];

  if (memories.length === 0) {
    return (
      <p className="mt-6 text-sm text-muted-foreground">
        {customer.assistant} doesn&apos;t remember anything about you yet. When
        you tell the chat about yourself, such as your team, it keeps a few
        short facts here.
      </p>
    );
  }

  const groups = MEMORY_KINDS.map((kind) => ({
    kind,
    memories: memories.filter((memory) => memory.kind === kind),
  })).filter((group) => group.memories.length > 0);

  return (
    <div className="mt-6 flex flex-col gap-6">
      {groups.map((group) => (
        <section key={group.kind} aria-labelledby={`memories-${group.kind}`}>
          <h3
            id={`memories-${group.kind}`}
            className="text-sm font-medium text-muted-foreground"
          >
            {KIND_LABEL[group.kind]}
          </h3>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-card text-card-foreground">
            {group.memories.map((memory) => (
              <li
                key={memory.id}
                className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
              >
                <span className="min-w-0">{memory.text}</span>
                {canForget ? (
                  <form action={forgetMemory.bind(null, memory.id)}>
                    <Button
                      type="submit"
                      variant="outline"
                      size="sm"
                      aria-label={`Forget: ${memory.text}`}
                    >
                      Forget
                    </Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {canForget ? (
        <form action={forgetAllMemories} className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            Forget all also deletes the conversations {customer.assistant} keeps
            for you on the server.
          </p>
          <Button type="submit" variant="destructive" className="self-start">
            Forget all
          </Button>
        </form>
      ) : null}
    </div>
  );
}
