import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasServiceAuthorization } from '../src/lib/server/serviceAuth.ts';

const url = 'https://nowplaying.example.invalid/internal';
const secret = 'synthetic-service-credential';
const request = new Request(url, { headers: { Authorization: `Bearer ${secret}` } });

test('requires a configured service credential', () => {
  assert.equal(hasServiceAuthorization(request, undefined), false);
  assert.equal(hasServiceAuthorization(request, ''), false);
});

test('accepts only the matching bearer credential', () => {
  assert.equal(hasServiceAuthorization(request, secret), true);
  assert.equal(hasServiceAuthorization(request, 'another-synthetic-credential'), false);
  assert.equal(hasServiceAuthorization(new Request(url), secret), false);
});
