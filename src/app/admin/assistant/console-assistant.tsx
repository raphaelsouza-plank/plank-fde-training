"use client";

import { io } from "next/cache";
import { use, useState } from "react";

import { Chat } from "@/components/chat";

/**
 * The console's assistant: the web chat in a fixed-height panel, in a conversation of its
 * own. It starts fresh on every visit and is never saved, so it stays apart from the
 * conversations on /chat. Its id is random, so it must not be decided while the page
 * prerenders, or every visitor would share one: io() suspends there, and the page's
 * Suspense boundary ships the fallback instead.
 */
export function ConsoleAssistant({ assistant }: { assistant: string }) {
  use(io());
  const [id] = useState(() => crypto.randomUUID());

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <Chat assistant={assistant} id={id} className="h-[32rem] min-h-0" />
    </div>
  );
}
