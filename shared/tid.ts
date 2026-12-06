// AT Protocol TIDs: 13 chars of base32-sortable encoding a 64-bit integer whose
// top bit is 0, followed by 53 bits of microseconds since the Unix epoch and a
// 10-bit clock identifier. Lexicographic order equals time order, which lets a
// timestamp double as a listRecords cursor ("records older than this").

const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';
const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

export function isTid(s: string | undefined | null): s is string {
  return typeof s === 'string' && TID_RE.test(s);
}

/** Build a TID from microseconds since the epoch and a clock id (0-1023). */
export function tidFromMicros(micros: number | bigint, clockId = 0): string {
  let n = (BigInt(micros) << 10n) | BigInt(clockId & 0x3ff);
  let out = '';
  for (let i = 0; i < 13; i++) {
    out = ALPHABET[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return out;
}

export function tidFromMs(ms: number, clockId = 0): string {
  return tidFromMicros(BigInt(Math.floor(ms)) * 1000n, clockId);
}

/** Microseconds encoded in a TID, or null when the string is not a TID. */
export function tidToMicros(tid: string | undefined | null): number | null {
  if (!isTid(tid)) return null;
  let n = 0n;
  for (const c of tid) n = (n << 5n) | BigInt(ALPHABET.indexOf(c));
  return Number(n >> 10n);
}

/** Last path segment of an AT-URI (the rkey). */
export function rkeyOf(uri: string): string {
  return uri.slice(uri.lastIndexOf('/') + 1);
}

/** Small, stable 10-bit hash used to derive deterministic clock ids. */
export function clockIdFor(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) & 0x3ff;
}
