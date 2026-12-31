import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { query } from "@/lib/db";
import { sid } from "@/lib/fixtures/twilio";
import { NO_ACCOUNT } from "@/lib/twilio";

// Signed in: src/lib/protected.test.ts checks that only employees and above see it.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

const { default: ChannelsPage } = await import("./page");

beforeEach(async () => {
  await query("DELETE FROM outbound");
});

/** A reply to message `n`, with the columns given. */
async function reply(n: number, columns: Record<string, unknown>) {
  const row = {
    id: sid(n),
    person: "sms:+15105550142",
    channel: "sms",
    address: "+15105550142",
    body: "It ships Monday.",
    ...columns,
  };
  const names = Object.keys(row);
  await query(
    `INSERT INTO outbound (${names.join(", ")})
     VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(row),
  );
}

describe("/admin/channels", () => {
  it("shows each reply, where it stands, Twilio's id and word, and why one failed", async () => {
    await reply(1, { state: "failed", error: NO_ACCOUNT });
    await reply(2, {
      channel: "whatsapp",
      state: "sent",
      provider_id: sid(90),
      provider_status: "delivered",
      template: true,
      created_at: "2026-12-31T09:00:00Z",
    });
    await reply(3, {
      state: "retrying",
      error: "Twilio 20503: Service Unavailable",
      attempts: 2,
    });

    const html = renderToStaticMarkup(await ChannelsPage());

    expect(html).toContain(NO_ACCOUNT);
    expect(html).toContain("Failed");
    expect(html).toContain(sid(90));
    expect(html).toContain("delivered");
    expect(html).toContain("WhatsApp");
    expect(html).toContain("The approved template");
    expect(html).toContain("Retrying");
    expect(html).toContain("Twilio 20503: Service Unavailable");
    expect(html).toContain("2 attempts");
  });

  it("says so when nothing has been sent", async () => {
    expect(renderToStaticMarkup(await ChannelsPage())).toContain(
      "No reply has been sent by SMS or WhatsApp yet.",
    );
  });
});
