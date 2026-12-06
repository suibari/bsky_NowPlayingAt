import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBoundedJson, RequestBodyTooLarge } from '../src/lib/server/readBoundedJson.ts';

const url = 'https://nowplaying.example.invalid/1/submit-listens';
const payload = new TextEncoder().encode('{"track":"曲"}');

test('accepts an exact-size body with UTF-8 split across chunks', async () => {
  const body = new ReadableStream({
    start(controller) {
      for (const byte of payload) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const request = new Request(url, { method: 'POST', body, duplex: 'half' });
  assert.deepEqual(await readBoundedJson(request, payload.length), { track: '曲' });
});

test('rejects a stream over the byte limit regardless of its header and cancels it', async () => {
  for (const headers of [undefined, { 'Content-Length': '1' }]) {
    let cancelled = false;
    const body = new ReadableStream({
      start(controller) { controller.enqueue(payload); },
      cancel() { cancelled = true; },
    });
    const request = new Request(url, { method: 'POST', headers, body, duplex: 'half' });
    await assert.rejects(readBoundedJson(request, payload.length - 1), RequestBodyTooLarge);
    assert.equal(cancelled, true);
  }
});

test('rejects a declared body over the limit and reports malformed JSON separately', async () => {
  const request = new Request(url, { method: 'POST', headers: { 'Content-Length': '100' }, body: payload });
  await assert.rejects(readBoundedJson(request, 30), RequestBodyTooLarge);
  assert.equal(request.bodyUsed, false);
  await assert.rejects(readBoundedJson(new Request(url, { method: 'POST', body: '{' }), 30), SyntaxError);
});
