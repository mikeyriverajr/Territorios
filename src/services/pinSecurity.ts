/**
 * Utilidades de seguridad para PINs: hash salteado (PBKDF2-SHA256 con fallback SHA-256 puro),
 * verificador de sesión sin almacenar PIN en texto plano y bloqueo por intentos fallidos.
 */

const PIN_ATTEMPTS_STORAGE_KEY = 'terrimap_pin_attempts_v1';
const PBKDF2_ITERATIONS = 100000;

interface PinAttemptEntry {
  failedCount: number;
  lockedUntilMs: number;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

/**
 * Implementación compacta de SHA-256 en JS puro (funciona incluso sin HTTPS / crypto.subtle).
 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const withOne = bytes.length + 1;
  const padLen = (64 - ((withOne + 8) % 64)) % 64;
  const totalLen = withOne + padLen + 8;
  const buf = new Uint8Array(totalLen);
  buf.set(bytes, 0);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(totalLen - 8, highBits, false);
  view.setUint32(totalLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4, h5, h6, h7].forEach((val, idx) => {
    outView.setUint32(idx * 4, val, false);
  });
  return bytesToHex(out);
}

function generateSaltHex(byteLength = 16): string {
  const buf = new Uint8Array(byteLength);
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < byteLength; i++) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToHex(buf);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function derivePbkdf2Hex(
  rawPin: string,
  saltHex: string,
  iterations: number
): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  const keyMaterial = await subtle.importKey(
    'raw',
    new TextEncoder().encode(rawPin),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltBytes = hexToBytes(saltHex);
  const saltBuffer = saltBytes.buffer.slice(
    saltBytes.byteOffset,
    saltBytes.byteOffset + saltBytes.byteLength
  ) as ArrayBuffer;
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

export function isHashedPin(value?: string): boolean {
  if (!value) return false;
  return (
    value.startsWith('pbkdf2$sha256$') ||
    value.startsWith('sha256$')
  );
}

/**
 * Genera un hash salteado del PIN para almacenamiento seguro.
 */
export async function hashPin(rawPin: string): Promise<string> {
  const cleanPin = rawPin.trim();
  if (!cleanPin) return '';
  if (isHashedPin(cleanPin)) return cleanPin;

  const saltHex = generateSaltHex(16);
  try {
    const derived = await derivePbkdf2Hex(cleanPin, saltHex, PBKDF2_ITERATIONS);
    if (derived) {
      return `pbkdf2$sha256$${PBKDF2_ITERATIONS}$${saltHex}$${derived}`;
    }
  } catch {
    // Fallback a SHA-256 puro si crypto.subtle falla en origen no seguro
  }

  const fallbackDigest = sha256Hex(`${saltHex}:${cleanPin}`);
  return `sha256$${saltHex}$${fallbackDigest}`;
}

/**
 * Verifica un PIN ingresado contra un hash almacenado o contra un PIN heredado en texto plano.
 */
export async function verifyPin(
  rawPin: string,
  storedPinOrHash?: string
): Promise<boolean> {
  const cleanPin = rawPin.trim();
  const stored = (storedPinOrHash || '').trim();
  if (!cleanPin || !stored) return false;

  if (stored.startsWith('pbkdf2$sha256$')) {
    const parts = stored.split('$');
    if (parts.length !== 5) return false;
    const iterations = Number(parts[2]);
    const saltHex = parts[3];
    const expectedHex = parts[4];
    if (!iterations || !saltHex || !expectedHex) return false;
    try {
      const derived = await derivePbkdf2Hex(cleanPin, saltHex, iterations);
      if (!derived) return false;
      return constantTimeEqual(derived, expectedHex);
    } catch {
      return false;
    }
  }

  if (stored.startsWith('sha256$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const saltHex = parts[1];
    const expectedHex = parts[2];
    if (!saltHex || !expectedHex) return false;
    const computed = sha256Hex(`${saltHex}:${cleanPin}`);
    return constantTimeEqual(computed, expectedHex);
  }

  return constantTimeEqual(cleanPin, stored);
}

/**
 * Crea un verificador determinista para persistir sesiones en localStorage sin guardar el PIN.
 */
export async function createSessionVerifier(
  userKey: string,
  storedPinOrHash: string
): Promise<string> {
  return `v1$${sha256Hex(`terrimap-session:${userKey}:${storedPinOrHash.trim()}`)}`;
}

function readPinAttemptMap(): Record<string, PinAttemptEntry> {
  try {
    const raw = localStorage.getItem(PIN_ATTEMPTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, PinAttemptEntry>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePinAttemptMap(map: Record<string, PinAttemptEntry>): void {
  try {
    localStorage.setItem(PIN_ATTEMPTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function getPinLockoutState(userKey: string): {
  locked: boolean;
  remainingSeconds: number;
  failedCount: number;
} {
  const map = readPinAttemptMap();
  const entry = map[userKey];
  if (!entry) {
    return { locked: false, remainingSeconds: 0, failedCount: 0 };
  }
  const now = Date.now();
  if (entry.lockedUntilMs > now) {
    return {
      locked: true,
      remainingSeconds: Math.max(1, Math.ceil((entry.lockedUntilMs - now) / 1000)),
      failedCount: entry.failedCount,
    };
  }
  return {
    locked: false,
    remainingSeconds: 0,
    failedCount: entry.failedCount,
  };
}

export function recordPinFailure(userKey: string): {
  locked: boolean;
  remainingSeconds: number;
  failedCount: number;
} {
  const map = readPinAttemptMap();
  const prev = map[userKey] || { failedCount: 0, lockedUntilMs: 0 };
  const nextCount = prev.failedCount + 1;
  let lockSeconds = 0;
  if (nextCount >= 8) {
    lockSeconds = 120;
  } else if (nextCount >= 5) {
    lockSeconds = 30;
  }
  const lockedUntilMs = lockSeconds > 0 ? Date.now() + lockSeconds * 1000 : 0;
  map[userKey] = {
    failedCount: nextCount,
    lockedUntilMs,
  };
  writePinAttemptMap(map);
  return {
    locked: lockSeconds > 0,
    remainingSeconds: lockSeconds,
    failedCount: nextCount,
  };
}

export function clearPinFailures(userKey: string): void {
  const map = readPinAttemptMap();
  if (userKey in map) {
    delete map[userKey];
    writePinAttemptMap(map);
  }
}
