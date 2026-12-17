import { beforeEach, describe, expect, it } from "vitest";

import {
  chatSummary,
  keepChatSummary,
  MAX_CHAT_SUMMARIES,
  resetChatSummaries,
} from "./chat-summary";

const ANA = "visitor-ana";
const BEN = "visitor-ben";

beforeEach(() => resetChatSummaries());

describe("chat summaries", () => {
  it("hands a visitor back the summary kept for that chat", () => {
    keepChatSummary(ANA, "chat-1", { text: "Lisbon.", through: "m3" });
    expect(chatSummary(ANA, "chat-1")).toEqual({
      text: "Lisbon.",
      through: "m3",
    });
    expect(chatSummary(ANA, "chat-2")).toBeUndefined();
  });

  it("never hands one visitor's summary to another with the same chat id", () => {
    keepChatSummary(ANA, "chat-1", { text: "Ana's offsite.", through: "m3" });
    expect(chatSummary(BEN, "chat-1")).toBeUndefined();
  });

  it("doesn't confuse a visitor and chat id that join to the same text", () => {
    keepChatSummary("a", "b:c", { text: "One.", through: "m1" });
    expect(chatSummary("a:b", "c")).toBeUndefined();
  });

  it(`keeps at most ${MAX_CHAT_SUMMARIES} chats, dropping the least recently used`, () => {
    for (let i = 0; i < MAX_CHAT_SUMMARIES; i += 1) {
      keepChatSummary(ANA, `chat-${i}`, { text: `${i}`, through: "m" });
    }
    // Reading chat-0 makes it recent, so chat-1 is the one to go.
    expect(chatSummary(ANA, "chat-0")).toBeDefined();
    keepChatSummary(ANA, "one-more", { text: "new", through: "m" });
    expect(chatSummary(ANA, "chat-0")).toBeDefined();
    expect(chatSummary(ANA, "chat-1")).toBeUndefined();
    expect(chatSummary(ANA, "one-more")).toBeDefined();
  });
});
