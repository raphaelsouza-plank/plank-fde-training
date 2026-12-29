import { refresh } from "next/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addVendor } from "@/app/admin/vendors/actions";
import { CHAT_REQUESTS_PER_HOUR } from "@/lib/chat-access";
import { query } from "@/lib/db";
import { listVendors, NewVendorSchema } from "@/lib/generated/vendor";

import { readForm } from "./entities";
import { type FormField } from "./entity-model";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }),
}));

const SECRET = "entities-secret-for-tests";

const form = (values: Record<string, string>, key = SECRET) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  data.set("key", key);
  return data;
};

beforeEach(async () => {
  vi.stubEnv("CHAT_API_SECRET", SECRET);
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

  it("asks for the access key, counts a wrong one, and stores nothing", async () => {
    const state = await addVendor(
      { error: null },
      form({ name: "Lumen" }, "wrong"),
    );
    expect(state).toMatchObject({ needsKey: true, values: { name: "Lumen" } });
    expect(state.values).not.toHaveProperty("key");
    const [{ count }] = await query<{ count: number }>(
      "SELECT count(*)::int AS count FROM chat_requests",
    );
    expect(count).toBe(1);
    expect(await listVendors()).toEqual([]);
  });

  it("refuses even the right key once the hour's tries are used, storing nothing", async () => {
    for (let i = 0; i < CHAT_REQUESTS_PER_HOUR; i++) {
      const state = await addVendor(
        { error: null },
        form({ name: "Lumen" }, "guess"),
      );
      expect(state.needsKey).toBe(true);
    }
    const state = await addVendor({ error: null }, form({ name: "Lumen" }));
    expect(state).toMatchObject({
      error: "Too many tries this hour; try again later.",
      values: { name: "Lumen" },
    });
    expect(await listVendors()).toEqual([]);
  });

  it("adds nothing when the hour's tries can't be counted", async () => {
    await query("ALTER TABLE chat_requests RENAME TO chat_requests_away");
    try {
      const state = await addVendor({ error: null }, form({ name: "Lumen" }));
      expect(state.error).toBe("Adding a vendor isn't available right now.");
      expect(state.needsKey).toBeUndefined();
    } finally {
      await query("ALTER TABLE chat_requests_away RENAME TO chat_requests");
    }
    expect(await listVendors()).toEqual([]);
  });

  it("refuses outside development when no access key is set", async () => {
    vi.stubEnv("CHAT_API_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    const state = await addVendor({ error: null }, form({ name: "Lumen" }, ""));
    expect(state.error).toBe("Adding a vendor isn't available here.");
    expect(await listVendors()).toEqual([]);
  });
});
