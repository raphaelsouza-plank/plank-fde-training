import { InngestTestEngine } from "@inngest/test";
import { MockLanguageModelV4 } from "ai/test";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { linkCode, OPTED_IN } from "@/lib/channels";
import { query } from "@/lib/db";
import {
  accepted,
  sid,
  standIn,
  twilioAccount,
  unavailable,
} from "@/lib/fixtures/twilio";
import { listMemories } from "@/lib/memory";
import { listOutbound, REPLIES_PER_HOUR } from "@/lib/outbound";
import { NO_ACCOUNT } from "@/lib/twilio";

import { channelReply, STEP_RETRIES } from "./channel-reply";

// The real turn and the real extraction; only the model is the SDK's fake.
const model = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/routing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/routing")>()),
  modelFor: () => model.current,
}));

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};
/** A model that answers "It ships Monday.", and one new fact when asked for JSON. */
const fake = () =>
  new MockLanguageModelV4({
    modelId: "claude-haiku-5-5",
    doGenerate: async (options) => ({
      content: [
        {
          type: "text",
          text:
            options.responseFormat?.type === "json"
              ? JSON.stringify({
                  memories: [{ kind: "work", text: "The person buys paper." }],
                })
              : "It ships Monday.",
        },
      ],
      finishReason: { unified: "stop", raw: undefined },
      usage,
      warnings: [],
    }),
  });
let llm: MockLanguageModelV4;

const PHONE = "+15105550142";

let api: Awaited<ReturnType<typeof standIn>>;
beforeAll(async () => {
  api = await standIn();
});
afterAll(() => api.close());
beforeEach(async () => {
  for (const table of [
    "outbound",
    "channels",
    "link_codes",
    "conversations",
    "memories",
    "chat_notes",
  ]) {
    await query(`DELETE FROM ${table}`);
  }
  api.reset();
  twilioAccount(api.url);
  llm = fake();
  model.current = llm;
});
afterEach(() => vi.unstubAllEnvs());

/** Runs the workflow on message `n`, `text`, from `address` on `channel`. */
function run(
  n: number,
  text: string,
  channel: "sms" | "whatsapp" = "sms",
  address = PHONE,
) {
  return new InngestTestEngine({ function: channelReply }).execute({
    events: [
      {
        name: "channel/received",
        data: { id: sid(n), channel, address, text },
      },
    ],
  });
}

describe("channel-reply", () => {
  it("takes the turn, queues the reply, sends it once and keeps what the exchange taught", async () => {
    api.script(accepted(101));

    const { result } = await run(
      1,
      "I buy paper for the Oakland store. When does it ship?",
    );

    expect(result).toEqual({ id: sid(1), status: "sent" });
    expect(await listOutbound()).toEqual([
      expect.objectContaining({
        id: sid(1),
        person: `sms:${PHONE}`,
        body: "It ships Monday.",
        state: "sent",
        provider_id: sid(101),
      }),
    ]);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]!.form.get("Body")).toBe("It ships Monday.");
    expect(
      (await listMemories(`sms:${PHONE}`)).map((memory) => memory.text),
    ).toEqual(["The person buys paper."]);
  });

  it("answers a linked number in the person's own conversation, and keeps the fact for them", async () => {
    const person = "d8d8d8d8-0000-4000-8000-000000000000";
    const { code } = await linkCode(person, "chat-1");
    api.script(accepted(102), accepted(103));

    expect((await run(1, `link ${code}`)).result).toEqual({
      id: sid(1),
      status: "sent",
    });
    await run(2, "When does it ship?");

    expect((await listOutbound()).map((reply) => reply.person)).toEqual([
      person,
      person,
    ]);
    // The link itself is no exchange to learn from; the turn is.
    expect(await listMemories(person)).toHaveLength(1);
  });

  it("goes silent after STOP until START, on the address it came from only", async () => {
    const person = "d8d8d8d8-0000-4000-8000-000000000000";
    for (const [channel, n] of [
      ["sms", 1],
      ["whatsapp", 2],
    ] as const) {
      const { code } = await linkCode(person, "chat-1");
      api.script(accepted(110 + n));
      await run(n, `link ${code}`, channel);
    }
    api.reset();

    for (const [n, word] of [
      "STOP",
      "unsubscribe",
      "Cancel",
      "END",
      "quit",
    ].entries()) {
      expect((await run(10 + n, word)).result).toEqual({
        id: sid(10 + n),
        status: "unanswered",
      });
    }
    expect((await run(20, "Are you there?")).result).toMatchObject({
      status: "unanswered",
    });
    expect(api.requests).toEqual([]);
    expect(llm.doGenerateCalls).toHaveLength(0);

    // The same person's WhatsApp still gets answers.
    api.script(accepted(120));
    expect((await run(21, "Hello?", "whatsapp")).result).toMatchObject({
      status: "sent",
    });

    api.script(accepted(121), accepted(122));
    await run(22, "START");
    expect(api.requests.at(-1)!.form.get("Body")).toBe(OPTED_IN);
    expect((await run(23, "Are you there?")).result).toMatchObject({
      status: "sent",
    });
  });

  it("leaves an address unanswered past 10 replies in an hour, storing nothing", async () => {
    for (let n = 1; n <= REPLIES_PER_HOUR; n++) {
      await query(
        `INSERT INTO outbound (id, person, channel, address, body, state)
         VALUES ($1, $2, 'sms', $3, 'Earlier', 'sent')`,
        [sid(500 + n), `sms:${PHONE}`, PHONE],
      );
    }

    expect((await run(1, "One more?")).result).toEqual({
      id: sid(1),
      status: "unanswered",
    });
    expect(llm.doGenerateCalls).toHaveLength(0);
    expect(await query("SELECT 1 FROM channels")).toEqual([]);
    expect(await query("SELECT 1 FROM conversations")).toEqual([]);
    expect(await listOutbound()).toHaveLength(REPLIES_PER_HOUR);
  });

  it("lets STOP and START through past the hourly cap, which holds only turns", async () => {
    for (let n = 1; n <= REPLIES_PER_HOUR; n++) {
      await query(
        `INSERT INTO outbound (id, person, channel, address, body, state)
         VALUES ($1, $2, 'sms', $3, 'Earlier', 'sent')`,
        [sid(600 + n), `sms:${PHONE}`, PHONE],
      );
    }

    await run(1, "STOP");
    expect(
      await query("SELECT opted_out FROM channels WHERE address = $1", [PHONE]),
    ).toEqual([{ opted_out: true }]);

    api.script(accepted(140));
    expect((await run(2, "START")).result).toMatchObject({ status: "sent" });
    expect(api.requests.at(-1)!.form.get("Body")).toBe(OPTED_IN);
    expect(llm.doGenerateCalls).toHaveLength(0);
  });

  it("records a 503 and fails the step for a retry; after the last one, the reply is failed with it", async () => {
    api.script(unavailable);

    const { error } = await run(1, "When does it ship?");

    expect(JSON.stringify(error)).toMatch(/Twilio 20503/);
    expect((await listOutbound())[0]).toMatchObject({
      state: "retrying",
      error: "Twilio 20503: Service Unavailable",
    });

    const onFailure = channelReply.opts.onFailure as unknown as (ctx: {
      event: { data: { event: { data: { id: string } } } };
      error: Error;
    }) => Promise<unknown>;
    await onFailure({
      event: { data: { event: { data: { id: sid(1) } } } },
      error: new Error("Twilio 20503: Service Unavailable"),
    });
    expect(STEP_RETRIES).toBeGreaterThan(0);
    expect((await listOutbound())[0]).toMatchObject({
      state: "failed",
      error: "gave up: Twilio 20503: Service Unavailable",
    });
  });

  it("shows each reply failed with the reason when there is no Twilio account", async () => {
    vi.unstubAllEnvs();

    expect((await run(1, "When does it ship?")).result).toEqual({
      id: sid(1),
      status: "failed",
    });
    expect((await listOutbound())[0]).toMatchObject({
      state: "failed",
      error: NO_ACCOUNT,
    });
    expect(api.requests).toEqual([]);
  });

  it("answers a WhatsApp message as free text: the message opened the window", async () => {
    api.script(accepted(130));
    await run(1, "When does it ship?", "whatsapp");

    expect(Object.fromEntries(api.requests[0]!.form)).toMatchObject({
      To: `whatsapp:${PHONE}`,
      Body: "It ships Monday.",
    });
  });

  it("runs one message per address at a time, in order", () => {
    expect(channelReply.opts.concurrency).toEqual({
      key: "event.data.address",
      limit: 1,
    });
  });
});
