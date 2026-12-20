// Server-only (node:crypto). Generates the one-time password a Super Admin hands
// to an AB after resetting their password.
import { randomInt } from "node:crypto";

// No look-alike characters (0/O, 1/l/I), so it can be read out over the phone or
// typed from a message without mistakes. 16 characters from a 55-symbol alphabet
// is ~92 bits — far beyond guessing, and it is single-use anyway: the owner is
// forced to replace it at their first sign-in.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
export const TEMPORARY_PASSWORD_LENGTH = 16;

export function generateTemporaryPassword(length = TEMPORARY_PASSWORD_LENGTH): string {
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  // Guarantee a letter of each case and a digit so it also satisfies any
  // password-strength rule the project may enable later.
  if (!/[a-z]/.test(out) || !/[A-Z]/.test(out) || !/[0-9]/.test(out)) return generateTemporaryPassword(length);
  return out;
}
