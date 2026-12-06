import { describe, expect, test } from 'vitest';
import { clockIdFor, isTid, rkeyOf, tidFromMicros, tidFromMs, tidToMicros } from './tid';

describe('tid', () => {
  test('round-trips microseconds and clock id', () => {
    const micros = 1765000000123456;
    const tid = tidFromMicros(micros, 42);
    expect(isTid(tid)).toBe(true);
    expect(tid).toHaveLength(13);
    expect(tidToMicros(tid)).toBe(micros);
  });

  test('decodes a known TID', () => {
    // A real bsky.app post: rkey 3n3ufqhdgyc25, createdAt 2026-12-04T18:20:04.653Z.
    const micros = tidToMicros('3n3ufqhdgyc25');
    expect(new Date(micros! / 1000).toISOString()).toBe('2026-12-04T18:20:04.653Z');
  });

  test('sorts lexicographically by time', () => {
    const a = tidFromMs(Date.UTC(2025, 0, 1));
    const b = tidFromMs(Date.UTC(2026, 0, 1));
    expect(a < b).toBe(true);
  });

  test('rejects non-TID rkeys', () => {
    expect(isTid('self')).toBe(false);
    expect(tidToMicros('self')).toBeNull();
    expect(tidToMicros('ZZZZZZZZZZZZZ')).toBeNull();
    expect(tidToMicros(undefined)).toBeNull();
  });

  test('rkeyOf and clockIdFor', () => {
    expect(rkeyOf('at://did:plc:x/fm.teal.feed.play/3abc')).toBe('3abc');
    const c = clockIdFor('3legacyrkey22');
    expect(c).toBeGreaterThanOrEqual(0);
    expect(c).toBeLessThan(1024);
    expect(clockIdFor('3legacyrkey22')).toBe(c);
  });
});
