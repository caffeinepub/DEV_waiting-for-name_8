/**
 * AES-GCM 256-bit End-to-End Encryption utilities
 */

export async function generateEncryptionKey(): Promise<string> {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
  const exported = await crypto.subtle.exportKey("raw", key);
  return btoa(String.fromCharCode(...new Uint8Array(exported)));
}

export async function importEncryptionKey(
  keyBase64: string,
): Promise<CryptoKey> {
  const keyBytes = Uint8Array.from(atob(keyBase64), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptMessage(
  plaintext: string,
  cryptoKey: CryptoKey,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    encoded,
  );
  const ivB64 = btoa(String.fromCharCode(...iv));
  const ctB64 = btoa(String.fromCharCode(...new Uint8Array(encrypted)));
  return `${ivB64}:${ctB64}`;
}

export async function decryptMessage(
  ciphertext: string,
  cryptoKey: CryptoKey,
): Promise<string> {
  const parts = ciphertext.split(":");
  if (parts.length !== 2) throw new Error("Invalid ciphertext format");
  const [ivB64, ctB64] = parts;
  const iv = Uint8Array.from(atob(ivB64), (c) => c.charCodeAt(0));
  const ct = Uint8Array.from(atob(ctB64), (c) => c.charCodeAt(0));
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    cryptoKey,
    ct,
  );
  return new TextDecoder().decode(decrypted);
}

/* -------------------------------------------------------------------------
 * Optional password protection
 *
 * In password mode the invite link no longer carries the encryption key.
 * Instead it carries a random salt + a small verifier, and the real key is
 * derived in the browser from (password + salt) via PBKDF2. The password is
 * never stored and never sent anywhere — you need BOTH the link and the
 * password to read anything. We export the derived key to base64 and store
 * that locally, so the rest of the app keeps using the key exactly as before.
 * ------------------------------------------------------------------------- */

const VERIFY_TOKEN = "ghostchat-verify-v1";
const PBKDF2_ITERATIONS = 210000;
export const PROTECTED_PREFIX = "p.";
// Unambiguous alphabet (no 0/O/1/l/I) — generated passwords are copy-only.
const PW_ALPHABET =
  "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Cryptographically random, very long, practically never repeats.
export function generatePassword(): string {
  const groups = 6;
  const perGroup = 5;
  const n = groups * perGroup;
  const rnd = crypto.getRandomValues(new Uint32Array(n));
  let out = "";
  for (let i = 0; i < n; i++) {
    out += PW_ALPHABET[rnd[i] % PW_ALPHABET.length];
    if ((i + 1) % perGroup === 0 && i + 1 < n) out += "-";
  }
  return out;
}

export function generateSalt(): string {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...salt));
}

export async function deriveKeyFromPassword(
  password: string,
  saltB64: string,
): Promise<CryptoKey> {
  const salt = Uint8Array.from(atob(saltB64), (c) => c.charCodeAt(0));
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
}

export async function exportKeyToBase64(key: CryptoKey): Promise<string> {
  const raw = await crypto.subtle.exportKey("raw", key);
  return btoa(String.fromCharCode(...new Uint8Array(raw)));
}

export async function makeVerifier(key: CryptoKey): Promise<string> {
  return encryptMessage(VERIFY_TOKEN, key);
}

export async function checkPassword(
  password: string,
  saltB64: string,
  verifier: string,
): Promise<CryptoKey | null> {
  try {
    const key = await deriveKeyFromPassword(password, saltB64);
    const out = await decryptMessage(verifier, key);
    return out === VERIFY_TOKEN ? key : null;
  } catch {
    return null;
  }
}

export function isProtectedFragment(fragment: string): boolean {
  return fragment.startsWith(PROTECTED_PREFIX);
}

export function buildProtectedFragment(salt: string, verifier: string): string {
  return `${PROTECTED_PREFIX}${salt}.${verifier}`;
}

export function parseProtectedFragment(
  fragment: string,
): { salt: string; verifier: string } | null {
  if (!fragment.startsWith(PROTECTED_PREFIX)) return null;
  const rest = fragment.slice(PROTECTED_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot < 0) return null;
  const salt = rest.slice(0, dot);
  const verifier = rest.slice(dot + 1);
  if (!salt || !verifier) return null;
  return { salt, verifier };
}
