/**
 * The chat's access key in the browser: typed once when /api/chat or /api/generate
 * answers 401, kept for the tab in sessionStorage, and sent as `Authorization: Bearer`.
 * The chat and the Dashboards page share it.
 */

export const ACCESS_KEY_STORAGE = "workbot-chat-key";

/** The stored key, or "" when there is none or storage is blocked. */
export function readAccessKey(): string {
  try {
    return sessionStorage.getItem(ACCESS_KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

/** Keeps the key for the tab; without storage, the next request asks again. */
export function saveAccessKey(key: string): void {
  try {
    sessionStorage.setItem(ACCESS_KEY_STORAGE, key);
  } catch {
    // Storage is blocked: nothing to keep it in.
  }
}

/** The Authorization header for the stored key, or none. */
export function accessKeyHeaders(): Record<string, string> {
  const key = readAccessKey();
  return key ? { Authorization: `Bearer ${key}` } : {};
}
