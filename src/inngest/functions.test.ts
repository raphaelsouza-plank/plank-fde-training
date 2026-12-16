import { InngestTestEngine } from "@inngest/test";
import { describe, expect, it } from "vitest";

import { reminders } from "./functions";

const ID = "5b1f0f7e-0000-4000-8000-000000000001";

describe("reminders", () => {
  it("runs on reminders/requested and sends nothing yet", async () => {
    const t = new InngestTestEngine({ function: reminders });

    const { result } = await t.execute({
      events: [{ name: "reminders/requested", data: { id: ID } }],
    });

    expect(result).toEqual({ id: ID, sent: 0 });
  });
});
