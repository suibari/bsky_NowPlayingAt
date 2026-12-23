// A fetch wrapper for requests whose destination comes from someone else's data
// (DID documents, PDS endpoints). It bounds how long a request may take, refuses
// to follow redirects, and caps how much of the response is read.
//
// Fixed destinations (public APIs, our own Workers API, PostgREST) use it too,
// so that a stalled or misbehaving service cannot hold the caller forever.
// Requests that carry credentials keep refusing redirects; unauthenticated
// requests to a fixed public API may opt into following them.
//
// Written against the WHATWG fetch API only, so it runs in Node, Workers and
// browsers alike. Redirects are refused with `redirect: 'manual'` plus a status
// check rather than `redirect: 'error'`, which Workers does not support.

export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

export type GuardedFetchErrorCode = 'redirect' | 'timeout' | 'too_large';

export class GuardedFetchError extends Error {
  constructor(
    readonly code: GuardedFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'GuardedFetchError';
  }
}

export interface GuardedFetchOptions {
  /** Time allowed for the whole exchange, body included. */
  timeoutMs?: number;
  /** Largest response body read, in bytes. */
  maxBytes?: number;
  /**
   * Follow redirects instead of refusing them. Only for unauthenticated
   * requests to fixed destinations: credentials would go to the new host.
   */
  followRedirects?: boolean;
  /** Underlying fetch; defaults to the global one, looked up on each call. */
  fetch?: typeof fetch;
}

// Statuses whose Response must not carry a body.
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function isRedirect(res: Response): boolean {
  // Browsers hide manual redirects behind an opaque response with status 0.
  if (res.type === 'opaqueredirect') return true;
  return res.status >= 300 && res.status < 400 && res.status !== 304;
}

/** Reads the body up to `maxBytes`, cancelling the stream past that. */
async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new GuardedFetchError('too_large', `response body exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    body.set(c, offset);
    offset += c.byteLength;
  }
  return body;
}

/**
 * Builds a fetch with the guards above. The response it returns is fully
 * buffered, so the timeout and the size cap cover reading the body too. It has
 * the shape of `fetch`, so it can be handed to `new Agent({ service, fetch })`.
 */
export function createGuardedFetch(options: GuardedFetchOptions = {}): typeof fetch {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const follow = options.followRedirects ?? false;

  const guarded = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new GuardedFetchError('timeout', `request timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    if (callerSignal?.aborted) onCallerAbort();
    else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

    try {
      const res = await fetchImpl(input, {
        ...init,
        redirect: follow ? 'follow' : 'manual',
        signal: controller.signal,
      });

      if (!follow && isRedirect(res)) {
        await res.body?.cancel().catch(() => {});
        throw new GuardedFetchError('redirect', `redirect refused (status ${res.status})`);
      }

      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        await res.body?.cancel().catch(() => {});
        throw new GuardedFetchError('too_large', `declared body of ${declared} bytes exceeds ${maxBytes}`);
      }

      const body = await readCapped(res, maxBytes);
      // The body is already decoded and measured; the original framing
      // headers no longer describe it.
      const headers = new Headers(res.headers);
      headers.delete('content-encoding');
      headers.delete('content-length');
      return new Response(NULL_BODY_STATUSES.has(res.status) ? null : body, {
        status: res.status,
        statusText: res.statusText,
        headers,
      });
    } catch (e) {
      if (timedOut) {
        throw new GuardedFetchError('timeout', `request timed out after ${timeoutMs} ms`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };
  return guarded as typeof fetch;
}

/** The guarded fetch with default limits. */
export const guardedFetch: typeof fetch = createGuardedFetch();
