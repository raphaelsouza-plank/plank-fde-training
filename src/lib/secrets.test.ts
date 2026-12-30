import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { fingerprintOf, isCurrent, open, seal } from "./secrets";

const KEY_A = Buffer.alloc(32, 1).toString("base64");
const KEY_B = Buffer.alloc(32, 2).toString("base64");
const TOKEN = "github_pat_11AAAAAAA0123456789abcdefghij";
const ANA = "00000000-0000-4000-8000-00000000a0a0";

afterEach(() => vi.unstubAllEnvs());

describe("secrets", () => {
  it("seals with AES-256-GCM under SECRETS_KEY: ciphertext and the key's fingerprint, never the token", () => {
    vi.stubEnv("SECRETS_KEY", KEY_A);
    const sealed = seal(TOKEN, ANA);
    expect(sealed.fingerprint).toBe(
      fingerprintOf(Buffer.from(KEY_A, "base64")),
    );
    expect(sealed.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(sealed.sealed).not.toContain(TOKEN);
    expect(Buffer.from(sealed.sealed, "base64").toString()).not.toContain(
      TOKEN,
    );
    // 12-byte nonce, 16-byte tag, then the token's bytes.
    expect(Buffer.from(sealed.sealed, "base64")).toHaveLength(
      12 + 16 + TOKEN.length,
    );
    // A fresh nonce each time: the same token never seals the same way twice.
    expect(seal(TOKEN, ANA).sealed).not.toBe(sealed.sealed);
    expect(open(sealed, ANA)).toBe(TOKEN);
  });

  it("opens a token only for the owner it was sealed for", () => {
    vi.stubEnv("SECRETS_KEY", KEY_A);
    const sealed = seal(TOKEN, ANA);
    expect(() => open(sealed, "someone-else")).toThrow(
      /sealed for someone else/,
    );
  });

  it("opens under the previous key during a rotation, and only under the key its fingerprint names", () => {
    vi.stubEnv("SECRETS_KEY", KEY_A);
    const old = seal(TOKEN, ANA);

    vi.stubEnv("SECRETS_KEY", KEY_B);
    expect(() => open(old, ANA)).toThrow(/neither SECRETS_KEY nor/);
    vi.stubEnv("SECRETS_KEY_PREVIOUS", KEY_A);
    expect(open(old, ANA)).toBe(TOKEN);
    expect(isCurrent(old)).toBe(false);
    expect(isCurrent(seal(TOKEN, ANA))).toBe(true);

    // A fingerprint swapped onto another key's ciphertext fails; it never tries the other key.
    const forged = {
      ...old,
      fingerprint: fingerprintOf(Buffer.from(KEY_B, "base64")),
    };
    expect(() => open(forged, ANA)).toThrow(/can't be opened/);
  });

  it("fails loudly on a damaged token, a missing key and a key of the wrong length", () => {
    vi.stubEnv("SECRETS_KEY", KEY_A);
    const sealed = seal(TOKEN, ANA);
    const bytes = Buffer.from(sealed.sealed, "base64");
    bytes[bytes.length - 1] ^= 1;
    expect(() =>
      open({ ...sealed, sealed: bytes.toString("base64") }, ANA),
    ).toThrow(/damaged/);

    // A tag cut short, and a value too short to hold a nonce and a tag, are refused.
    const full = Buffer.from(sealed.sealed, "base64");
    const shortTag = Buffer.concat([
      full.subarray(0, 12 + 8),
      full.subarray(12 + 16),
    ]);
    expect(() =>
      open({ ...sealed, sealed: shortTag.toString("base64") }, ANA),
    ).toThrow(/can't be opened/);
    expect(() =>
      open({ ...sealed, sealed: full.subarray(0, 20).toString("base64") }, ANA),
    ).toThrow(/can't be opened/);

    vi.stubEnv("SECRETS_KEY", "");
    expect(() => seal(TOKEN, ANA)).toThrow(/SECRETS_KEY isn't set/);
    expect(() => open(sealed, ANA)).toThrow(/SECRETS_KEY isn't set/);

    vi.stubEnv("SECRETS_KEY", Buffer.alloc(16).toString("base64"));
    expect(() => seal(TOKEN, ANA)).toThrow(/must be 32 bytes/);
  });

  it("reads SECRETS_KEY and SECRETS_KEY_PREVIOUS only in src/lib/config.ts, and lists both in .env.example", () => {
    const readers: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
          const text = readFileSync(path, "utf8");
          // A file that reads the environment and names a sealing key.
          if (/process\.env/.test(text) && /SECRETS_KEY/.test(text))
            readers.push(path);
        }
      }
    };
    for (const dir of ["src", "cli", "mcp", "scripts"]) walk(dir);
    expect(readers).toEqual([join("src", "lib", "config.ts")]);

    const example = readFileSync(".env.example", "utf8");
    expect(example).toMatch(/^#\s+SECRETS_KEY\s/m);
    expect(example).toMatch(/^#\s+SECRETS_KEY_PREVIOUS\s/m);
  });
});
