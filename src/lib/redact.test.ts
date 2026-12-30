import { describe, expect, it } from "vitest";

import { redact } from "./redact";

describe("redact", () => {
  it.each([
    ["Bounce for ana.lima+work@fieldstone.example", "Bounce for [email]"],
    ["Call +1 415-555-0134 back", "Call [phone] back"],
    ["Call (415) 555-0134 back", "Call [phone] back"],
    ["Call 415.555.0134 back", "Call [phone] back"],
    ["Call +44 20 7946 0958 back", "Call [phone] back"],
    ["Card 4111 1111 1111 1111 declined", "Card [card] declined"],
    ["Card 4111-1111-1111-1111 declined", "Card [card] declined"],
    ["Card 378282246310005 declined", "Card [card] declined"],
    ["SSN 123-45-6789 on file", "SSN [ssn] on file"],
    ["401 for sk-ant-api03-abcdefghijklmnop_QRST", "401 for [key]"],
    ["bad token ghp_abcdefghijklmnopqrstuvwxyz0123456789", "bad token [key]"],
    ["bad github_pat_11AAAAAAA0123456789abcdefghij", "bad [key]"],
    [
      "revoked wbk_Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4cXV1eHF1dXg",
      "revoked [key]",
    ],
    ["AWS AKIAIOSFODNN7EXAMPLE refused", "AWS [key] refused"],
    [
      "env token_ghp_abcdefghijklmnopqrstuvwxyz012345 bad",
      "env token_[key] bad",
    ],
    ["key_sk-ant-api03-abcdefghijklmnop_QRST bad", "key_[key] bad"],
    ["Authorization: Bearer abc.def.ghi-123456", "Authorization: Bearer [key]"],
    [
      'Headers.append: "Bearer ghp_aaaaaaaaaaaaaaaaaaaa\u0000SECRETTAIL1234" is an invalid header value.',
      'Headers.append: "Bearer [key]" is an invalid header value.',
    ],
  ])("labels %j", (text, expected) => {
    expect(redact(text)).toBe(expected);
  });

  it.each([
    "Invoice INV-2024-00017 for 1,250.00 dollars",
    "Order 4111111111111112 failed",
    "Order #123456789012 shipped",
    "Request REQ-88 timed out after 30000 ms",
    "Ticket github#42 on 2026-12-29",
    "id 4155550134",
    "rate_limit_error: 429 Too Many Requests",
    "task-abcdefghijklmnopqrstuvwx finished",
  ])("keeps %j as written", (text) => {
    expect(redact(text)).toBe(text);
  });

  it("labels each kind in one message", () => {
    expect(
      redact(
        "Failed for ana@acme.example (415-555-0134), card 5555555555554444, key sk-proj-abcdefghijklmnopqrst, invoice 1234567812345678.",
      ),
    ).toBe(
      "Failed for [email] ([phone]), card [card], key [key], invoice 1234567812345678.",
    );
  });
});
