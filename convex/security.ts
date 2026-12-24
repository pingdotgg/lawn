const BASE62_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const PASSWORD_HASH_VERSION = "pbkdf2_sha256_v1";
const PASSWORD_SALT_BYTES = 16;
const PASSWORD_KEY_BYTES = 32;
const PASSWORD_ITERATIONS = 210_000;
export const textEncoder = new TextEncoder();

export function generateOpaqueToken(length: number): string {
  // Bytes at or above the last multiple of the alphabet size would favor its first characters.
  const limit = 256 - (256 % BASE62_ALPHABET.length);
  let result = "";
  while (result.length < length) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    if (byte < limit) result += BASE62_ALPHABET[byte % BASE62_ALPHABET.length];
  }
  return result;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

const hexToBytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));

export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }

  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left[i] ^ right[i];
  }
  return diff === 0;
}

async function derivePasswordHashBytes(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey("raw", textEncoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: Uint8Array.from(salt),
      iterations,
    },
    key,
    PASSWORD_KEY_BYTES * 8,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length === 0) {
    throw new Error("Password cannot be empty");
  }

  const salt = crypto.getRandomValues(new Uint8Array(PASSWORD_SALT_BYTES));
  const hash = await derivePasswordHashBytes(password, salt, PASSWORD_ITERATIONS);
  return `${PASSWORD_HASH_VERSION}$${PASSWORD_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(hash)}`;
}

export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  try {
    const [version, iterationsRaw, saltHex, hashHex] = encodedHash.split("$");
    if (version !== PASSWORD_HASH_VERSION) {
      return false;
    }

    const iterations = Number.parseInt(iterationsRaw, 10);
    const salt = hexToBytes(saltHex);
    const storedHash = hexToBytes(hashHex);
    const derivedHash = await derivePasswordHashBytes(password, salt, iterations);
    return constantTimeEqual(derivedHash, storedHash);
  } catch {
    return false;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A 256-bit random secret, 43 URL-safe characters. Used for agent credentials. */
export function generateSecret(): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

export const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** SHA-256 as base64url. Agent credentials are only ever stored in this form. */
export async function hashSecret(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}
