import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import { config } from "./config.ts";

/**
 * Seals a secret, such as a person's GitHub token, so the database holds only ciphertext:
 * AES-256-GCM under SECRETS_KEY, a fresh 12-byte nonce each time, bound to `owner` (the
 * additional data), so a sealed value copied to another owner's row doesn't open. Each
 * sealed value carries its key's fingerprint; `open` takes SECRETS_KEY or, during a
 * rotation, SECRETS_KEY_PREVIOUS, whichever that fingerprint names, and fails loudly on
 * any other key, a damaged value or the wrong owner. Plain Node loads it (`pnpm users`).
 */

/** A sealed secret: its key's fingerprint, and the nonce, tag and ciphertext. */
export type Sealed = { fingerprint: string; sealed: string };

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** The first 16 hex characters of the key's sha256: names a key without revealing it. */
export function fingerprintOf(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** The key new secrets are sealed under; throws when SECRETS_KEY isn't set. */
function currentKey(): Buffer {
  const key = config.secretsKey;
  if (!key) {
    throw new Error(
      "SECRETS_KEY isn't set, so no token can be sealed or opened. Set it to 32 bytes in base64 (openssl rand -base64 32).",
    );
  }
  return key;
}

/** Whether `sealed` is under SECRETS_KEY already, so a reseal would change nothing. */
export function isCurrent({ fingerprint }: Sealed): boolean {
  return fingerprint === fingerprintOf(currentKey());
}

/** Seals `secret` for `owner` under SECRETS_KEY. */
export function seal(secret: string, owner: string): Sealed {
  const key = currentKey();
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(owner));
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return {
    fingerprint: fingerprintOf(key),
    sealed: Buffer.concat([nonce, cipher.getAuthTag(), body]).toString(
      "base64",
    ),
  };
}

/**
 * The secret `seal` sealed for `owner`. Throws when no key this deployment holds has the
 * sealed value's fingerprint, or when the value is damaged or sealed for someone else.
 */
export function open({ fingerprint, sealed }: Sealed, owner: string): string {
  const key = [currentKey(), config.secretsKeyPrevious].find(
    (candidate) => candidate && fingerprintOf(candidate) === fingerprint,
  );
  if (!key) {
    throw new Error(
      `This token was sealed under key ${fingerprint}, which neither SECRETS_KEY nor SECRETS_KEY_PREVIOUS is. Set the key it was sealed under as SECRETS_KEY_PREVIOUS, or connect the token again.`,
    );
  }
  const bytes = Buffer.from(sealed, "base64");
  try {
    if (bytes.length < NONCE_BYTES + TAG_BYTES) throw new Error("too short");
    // The tag's full length, so a tag cut short in the row is refused.
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(0, NONCE_BYTES),
      { authTagLength: TAG_BYTES },
    );
    decipher.setAAD(Buffer.from(owner));
    decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    return Buffer.concat([
      decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error(
      "This token can't be opened: it is damaged, or it was sealed for someone else. Connect it again.",
    );
  }
}
