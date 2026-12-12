import argon2 from "argon2";

// Argon2id with the minimum parameters recommended by OWASP (19 MiB memory, 2 passes).
// The hash string contains its own random salt and parameters, so only this one string is stored.
const OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export const hashPassword = (plain) => argon2.hash(plain, OPTIONS);

export async function verifyPassword(hash, plain) {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

// Used when the email does not exist, so "unknown email" takes as long as "wrong password"
// and an attacker cannot discover which emails are registered by measuring response time.
export const DUMMY_HASH = await argon2.hash("not-a-real-password-for-timing", OPTIONS);
