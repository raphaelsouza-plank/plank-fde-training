import { refresh } from "next/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addVendor } from "@/app/admin/vendors/actions";
import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { listVendors, NewVendorSchema } from "@/lib/generated/vendor";

import { readForm } from "./entities";
import { type FormField } from "./entity-model";

// Signed in as an admin: src/lib/protected.test.ts checks the refusals.
vi.mock("@/lib/require-user", () => import("@/lib/fixtures/signed-in"));

vi.mock("next/cache", () => ({ refresh: vi.fn() }));

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
};

beforeEach(async () => {
  await query("DELETE FROM vendors");
  await query("DELETE FROM chat_requests");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("readForm", () => {
  const FIELDS: FormField[] = [
    { name: "name", label: "Name", type: "text", required: true },
    { name: "email", label: "Email", type: "email", required: false },
    { name: "size", label: "Size", type: "number", required: false },
    { name: "open", label: "Open", type: "boolean", required: false },
  ];

  it("trims text, leaves out empty fields, reads numbers and checkboxes", () => {
    expect(
      readForm(
        form({ name: "  Acme ", email: "", size: "12.5", open: "on" }),
        FIELDS,
      ),
    ).toEqual({ name: "Acme", size: 12.5, open: true });
  });

  it("reads a number that isn't one as NaN, an unticked box as false, and nothing it doesn't know", () => {
    const values = readForm(form({ size: "many", colour: "red" }), FIELDS);
    expect(values).toEqual({ size: NaN, open: false });
  });
});

describe("a generated schema's messages (vendors)", () => {
  it("says a required field left out is required, and a value of the wrong type what it must be", () => {
    const message = (input: unknown) =>
      NewVendorSchema.safeParse(input).error?.issues.map((i) => i.message);
    expect(message({})).toEqual(["Name is required."]);
    expect(message({ name: 5 })).toEqual(["Name must be text."]);
    expect(message({ name: "a\u0000b" })).toEqual([
      "Name can't hold a NUL character.",
    ]);
    expect(message({ name: "Lumen", email: 5 })).toEqual([
      "Email must be an email address.",
    ]);
  });
});

describe("a generated page's add action (vendors)", () => {
  it("adds the vendor and refreshes the page", async () => {
    const state = await addVendor(
      { error: null },
      form({ name: "Lumen Supply", email: "billing@lumen.example", phone: "" }),
    );
    expect(state).toEqual({ error: null, saved: "Added the vendor." });
    expect(await listVendors()).toMatchObject([
      {
        name: "Lumen Supply",
        email: "billing@lumen.example",
        phone: null,
        website: null,
      },
    ]);
    expect(refresh).toHaveBeenCalled();
  });

  it("refuses a vendor without its name, or with an email that isn't one, with a clear message, storing nothing", async () => {
    const state = await addVendor(
      { error: null },
      form({ name: " ", email: "lumen" }),
    );
    expect(state.error).toBe(
      "Name is required. Email must be an email address.",
    );
    expect(state.values).toEqual({ name: " ", email: "lumen" });
    expect(await listVendors()).toEqual([]);
  });

  it("refuses a value over its field's limit", async () => {
    const state = await addVendor(
      { error: null },
      form({ name: "Lumen", phone: "1".repeat(41) }),
    );
    expect(state.error).toBe("Phone can be at most 40 characters.");
    expect(await listVendors()).toEqual([]);
  });

  it(`adds for anyone, on a deployment too, and takes no turn: more than ${CHAT_REQUESTS_PER_HOUR} an hour are added`, async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    for (let i = 0; i <= CHAT_REQUESTS_PER_HOUR; i++) {
      const state = await addVendor({ error: null }, form({ name: `V${i}` }));
      expect(state.error).toBeNull();
    }
    expect(await listVendors()).toHaveLength(CHAT_REQUESTS_PER_HOUR + 1);
    const [{ count }] = await query<{ count: number }>(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(count).toBe(0);
  });
});
