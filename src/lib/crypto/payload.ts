import { open, seal } from "@/lib/crypto/seal";

/** Encrypts a JSON value the same way tokens are stored. Existing plaintext rows stay readable. */
export function encodeStoredJson(value: unknown): string {
  return seal(JSON.stringify(value));
}

export function decodeStoredJson(payload: string): unknown {
  const trimmed = payload.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return JSON.parse(trimmed);
  return JSON.parse(open(trimmed));
}
