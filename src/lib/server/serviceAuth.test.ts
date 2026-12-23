import { describe, expect, test } from 'vitest';
import { hasServiceAuthorization } from './serviceAuth';

const url = 'https://nowplaying.example.invalid/internal';
const secret = 'synthetic-service-credential';
const request = new Request(url, { headers: { Authorization: `Bearer ${secret}` } });

describe('hasServiceAuthorization', () => {
  test('requires a configured service credential', () => {
    expect(hasServiceAuthorization(request, undefined)).toBe(false);
    expect(hasServiceAuthorization(request, '')).toBe(false);
  });

  test('accepts only the matching bearer credential', () => {
    expect(hasServiceAuthorization(request, secret)).toBe(true);
    expect(hasServiceAuthorization(request, 'another-synthetic-credential')).toBe(false);
    expect(hasServiceAuthorization(new Request(url), secret)).toBe(false);
  });
});
