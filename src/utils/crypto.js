import crypto from "node:crypto";

// 32 random bytes = 256 bits of unguessable randomness, as URL-safe text.
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");
export const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

// Compare two secrets without leaking (through timing) how many leading characters matched.
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}
