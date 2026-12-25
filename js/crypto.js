// Client-side ROM vault: PBKDF2-SHA-256 + AES-GCM-256.
// Ciphertext and KDF parameters live in IndexedDB. The password is never stored
// in git, and it is kept in sessionStorage only when the player asks this tab
// to remember it.

export const KDF_ITERATIONS = 210000;
export const VAULT_VERSION = 1;

export class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function bytesToB64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function b64ToBytes(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(password, salt, iterations) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export function looksLikeGbaRom(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 0xC0) return false;
  // Nintendo logo checksum byte at 0xB2 is 0x96 on licensed GBA carts.
  return bytes[0xB2] === 0x96;
}

export async function encryptRom(password, romBytes, meta = {}) {
  if (!password) throw new VaultError("password", "Enter the password.");
  if (!looksLikeGbaRom(romBytes)) {
    throw new VaultError("rom", "That file does not look like a Game Boy Advance ROM.");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, KDF_ITERATIONS);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, romBytes)
  );
  return {
    version: VAULT_VERSION,
    cipher: "AES-GCM",
    kdf: "PBKDF2",
    hash: "SHA-256",
    keyLength: 256,
    iterations: KDF_ITERATIONS,
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    plaintextSize: romBytes.byteLength,
    romName: meta.romName || "game.gba",
    ciphertext: cipher,
  };
}

export async function decryptRom(password, record) {
  if (!record || record.cipher !== "AES-GCM" || record.kdf !== "PBKDF2") {
    throw new VaultError("format", "The stored ROM vault is not valid.");
  }
  const salt = typeof record.salt === "string" ? b64ToBytes(record.salt) : record.salt;
  const iv = typeof record.iv === "string" ? b64ToBytes(record.iv) : record.iv;
  const iterations = record.iterations || KDF_ITERATIONS;
  const ciphertext = record.ciphertext instanceof Uint8Array
    ? record.ciphertext
    : new Uint8Array(record.ciphertext);
  if (!salt || salt.length < 8 || !iv || iv.length !== 12 || !ciphertext.length) {
    throw new VaultError("format", "The stored ROM vault is not valid.");
  }
  const key = await deriveKey(password, salt, iterations);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  } catch {
    throw new VaultError("password", "Wrong password.");
  }
  const bytes = new Uint8Array(plain);
  if (record.plaintextSize && bytes.byteLength !== record.plaintextSize) {
    throw new VaultError("format", "The ROM decrypted to an unexpected size.");
  }
  if (!looksLikeGbaRom(bytes)) {
    throw new VaultError("format", "The decrypted file is not a Game Boy Advance ROM.");
  }
  return bytes;
}

export function packStateFile(cores) {
  const encoder = new TextEncoder();
  const magic = encoder.encode("Z4ST");
  const parts = [magic, u32(1), u32(cores.length)];
  for (const core of cores) {
    parts.push(u32(core.length), core);
  }
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function unpackStateFile(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) {
    throw new VaultError("state", "That save state file is not valid.");
  }
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic === "Z4ST") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint32(4, true);
    const count = view.getUint32(8, true);
    if (version !== 1 || count < 1 || count > 4) {
      throw new VaultError("state", "That save state file is not valid.");
    }
    const cores = [];
    let offset = 12;
    for (let i = 0; i < count; i++) {
      if (offset + 4 > bytes.length) throw new VaultError("state", "That save state file is truncated.");
      const size = view.getUint32(offset, true);
      offset += 4;
      if (offset + size > bytes.length) throw new VaultError("state", "That save state file is truncated.");
      cores.push(bytes.subarray(offset, offset + size));
      offset += size;
    }
    return cores;
  }
  // Raw mGBA save state from a single core.
  return [bytes];
}

function u32(value) {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, value, true);
  return buf;
}
