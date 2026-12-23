import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkPdsEndpoint,
  didWebDocumentUrl,
  getPdsEndpoint,
  resolvePdsEndpoint,
  validatePdsEndpoint,
} from './pdsEndpoint';

describe('validatePdsEndpoint', () => {
  it.each([
    ['https://pds.example.com', 'https://pds.example.com'],
    ['https://pds.example.com/', 'https://pds.example.com'],
    ['https://PDS.Example.COM', 'https://pds.example.com'],
    ['https://pds.example.com:443', 'https://pds.example.com'],
    ['https://pds.example.com:8443', 'https://pds.example.com:8443'],
    ['https://morel.us-east.host.bsky.network', 'https://morel.us-east.host.bsky.network'],
    ['https://bsky.social', 'https://bsky.social'],
    ['https://例え.jp', 'https://xn--r8jz45g.jp'],
    ['https://pds.xn--p1ai', 'https://pds.xn--p1ai'],
  ])('accepts %s', (input, origin) => {
    expect(validatePdsEndpoint(input)).toBe(origin);
  });

  it.each([
    // scheme
    ['http://pds.example.com', 'not_https'],
    ['ftp://pds.example.com', 'not_https'],
    ['wss://pds.example.com', 'not_https'],
    ['//pds.example.com', 'invalid_url'],
    ['pds.example.com', 'invalid_url'],
    // IPv4, including the forms the URL parser rewrites to dotted IPv4
    ['https://127.0.0.1', 'ip_literal'],
    ['https://192.168.1.10:2583', 'ip_literal'],
    ['https://10.0.0.1', 'ip_literal'],
    ['https://169.254.169.254', 'ip_literal'],
    ['https://2130706433', 'ip_literal'],
    ['https://0x7f.1', 'ip_literal'],
    ['https://127.1', 'ip_literal'],
    // IPv6
    ['https://[::1]', 'ip_literal'],
    ['https://[fd00::1]:8443', 'ip_literal'],
    ['https://[::ffff:127.0.0.1]', 'ip_literal'],
    // localhost and single labels
    ['https://localhost', 'private_name'],
    ['https://localhost:2583', 'private_name'],
    ['https://pds.localhost', 'private_name'],
    ['https://router', 'single_label'],
    ['https://pds.example.com.', 'invalid_hostname'],
    // private suffixes
    ['https://nas.local', 'private_name'],
    ['https://db.internal', 'private_name'],
    ['https://printer.lan', 'private_name'],
    ['https://server.home', 'private_name'],
    ['https://server.home.arpa', 'private_name'],
    ['https://1.0.0.127.in-addr.arpa', 'private_name'],
    ['https://box.localdomain', 'private_name'],
    ['https://pds.test', 'private_name'],
    ['https://pds.example', 'private_name'],
    ['https://PDS.LOCAL', 'private_name'],
    // malformed names
    ['https://-pds.example.com', 'invalid_hostname'],
    ['https://pds_1.example.com', 'invalid_hostname'],
    ['https://pds.example.c0m-', 'invalid_hostname'],
    // userinfo
    ['https://user:pass@pds.example.com', 'userinfo'],
    ['https://user@pds.example.com', 'userinfo'],
    ['https://@pds.example.com', 'userinfo'],
    ['https://pds.example.com@127.0.0.1', 'userinfo'],
    // path, query, fragment
    ['https://pds.example.com/xrpc', 'path'],
    ['https://pds.example.com/admin/', 'path'],
    ['https://pds.example.com//', 'path'],
    ['https://pds.example.com/?', 'query'],
    ['https://pds.example.com?a=1', 'query'],
    ['https://pds.example.com#', 'fragment'],
    ['https://pds.example.com/#x', 'fragment'],
    // ports
    ['https://pds.example.com:0', 'invalid_url'],
    ['https://pds.example.com:65536', 'invalid_url'],
    // input the URL parser would quietly rewrite
    ['https://pds.example.com\\@evil.example.com', 'invalid_url'],
    ['https://pds.exa\tmple.com', 'invalid_url'],
    [' https://pds.example.com', 'invalid_url'],
    ['', 'invalid_url'],
    [undefined, 'not_string'],
    [null, 'not_string'],
    [{ uri: 'https://pds.example.com' }, 'not_string'],
  ])('rejects %s (%s)', (input, reason) => {
    expect(checkPdsEndpoint(input)).toEqual({ ok: false, reason });
    expect(validatePdsEndpoint(input)).toBeNull();
  });
});

describe('didWebDocumentUrl', () => {
  it.each([
    ['did:web:example.com', 'https://example.com/.well-known/did.json'],
    ['did:web:Example.COM', 'https://example.com/.well-known/did.json'],
    ['did:web:pds.example.com%3A8443', 'https://pds.example.com:8443/.well-known/did.json'],
    ['did:web:pds.example.com%3a8443', 'https://pds.example.com:8443/.well-known/did.json'],
    ['did:web:pds.example.com%3A443', 'https://pds.example.com/.well-known/did.json'],
  ])('accepts %s', (did, url) => {
    expect(didWebDocumentUrl(did)).toBe(url);
  });

  it.each([
    'did:web:',
    'did:web:localhost',
    'did:web:localhost%3A2583',
    'did:web:127.0.0.1',
    'did:web:%5B%3A%3A1%5D',
    'did:web:nas.local',
    'did:web:router',
    'did:web:example.com:user:alice', // path-based did:web
    'did:web:example.com:8443', // port must be written %3A
    'did:web:example.com%3A', // empty port
    'did:web:example.com%3A0',
    'did:web:example.com%3A65536',
    'did:web:example.com%2Fadmin',
    'did:web:example.com%40evil.com',
    'did:web:user@example.com',
    'did:web:example.com/path',
    'did:web:example.com?x',
    'did:web:example.com#x',
    'did:plc:abc',
  ])('rejects %s', (did) => {
    expect(didWebDocumentUrl(did)).toBeNull();
  });
});

describe('resolvePdsEndpoint', () => {
  const PLC = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz';
  const doc = (id: string, serviceEndpoint: unknown, type = 'AtprotoPersonalDataServer') => ({
    id,
    service: [{ id: '#atproto_pds', type, serviceEndpoint }],
  });
  const serving = (body: unknown, status = 200) => {
    const urls: string[] = [];
    const fetchFn = (async (url: string) => {
      urls.push(String(url));
      return Response.json(body, { status });
    }) as typeof fetch;
    return { urls, fetchFn };
  };

  it('resolves a did:plc to its normalised origin', async () => {
    const { urls, fetchFn } = serving(doc(PLC, 'https://Morel.us-east.host.bsky.network/'));
    expect(await resolvePdsEndpoint(PLC, { fetch: fetchFn })).toEqual({
      ok: true,
      pds: 'https://morel.us-east.host.bsky.network',
    });
    expect(urls).toEqual([`https://plc.directory/${PLC}`]);
  });

  it('resolves a did:web through its well-known document', async () => {
    const did = 'did:web:pds.example.com%3A8443';
    const { urls, fetchFn } = serving(doc(did, 'https://pds.example.com:8443'));
    expect(await resolvePdsEndpoint(did, { fetch: fetchFn })).toEqual({ ok: true, pds: 'https://pds.example.com:8443' });
    expect(urls).toEqual(['https://pds.example.com:8443/.well-known/did.json']);
  });

  it('never fetches for a DID it refuses', async () => {
    const { urls, fetchFn } = serving({});
    expect(await resolvePdsEndpoint('did:plc:../../admin', { fetch: fetchFn })).toEqual({ ok: false, reason: 'unsupported_did' });
    expect(await resolvePdsEndpoint('did:web:localhost%3A2583', { fetch: fetchFn })).toEqual({ ok: false, reason: 'invalid_did_web' });
    expect(await resolvePdsEndpoint('did:key:z6Mk', { fetch: fetchFn })).toEqual({ ok: false, reason: 'unsupported_did' });
    expect(urls).toEqual([]);
  });

  it('refuses a document that belongs to another DID', async () => {
    const { fetchFn } = serving(doc('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', 'https://pds.example.com'));
    expect(await resolvePdsEndpoint(PLC, { fetch: fetchFn })).toEqual({ ok: false, reason: 'doc_id_mismatch' });
  });

  it.each([
    ['http://pds.example.com', 'endpoint_not_https'],
    ['https://192.168.0.2:2583', 'endpoint_ip_literal'],
    ['https://localhost', 'endpoint_private_name'],
    ['https://pds.example.com/admin', 'endpoint_path'],
    [42, 'endpoint_not_string'],
  ])('refuses the endpoint %s', async (endpoint, reason) => {
    const { fetchFn } = serving(doc(PLC, endpoint));
    expect(await resolvePdsEndpoint(PLC, { fetch: fetchFn })).toEqual({ ok: false, reason });
  });

  it('reports a missing PDS service and an unreadable document', async () => {
    expect(await resolvePdsEndpoint(PLC, { fetch: serving(doc(PLC, 'https://a.example.com', 'Other')).fetchFn }))
      .toEqual({ ok: false, reason: 'no_pds_service' });
    expect(await resolvePdsEndpoint(PLC, { fetch: serving({ id: PLC, service: 'x' }).fetchFn }))
      .toEqual({ ok: false, reason: 'no_pds_service' });
    expect(await resolvePdsEndpoint(PLC, { fetch: serving({}, 404).fetchFn }))
      .toEqual({ ok: false, reason: 'doc_unavailable' });
    const failing = (async () => { throw new TypeError('network'); }) as typeof fetch;
    expect(await resolvePdsEndpoint(PLC, { fetch: failing })).toEqual({ ok: false, reason: 'doc_unavailable' });
    const notJson = (async () => new Response('<html>')) as typeof fetch;
    expect(await resolvePdsEndpoint(PLC, { fetch: notJson })).toEqual({ ok: false, reason: 'doc_unavailable' });
  });
});

describe('getPdsEndpoint', () => {
  afterEach(() => vi.restoreAllMocks());

  it('returns null and logs only the DID and the reason', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const did = 'did:plc:ewvi7nxzyoun6zhxrhs64oiz';
    const fetchFn = (async () => Response.json({ id: did, service: [{ type: 'AtprotoPersonalDataServer', serviceEndpoint: 'http://10.0.0.5' }] })) as typeof fetch;
    expect(await getPdsEndpoint(did, { fetch: fetchFn })).toBeNull();
    expect(warn).toHaveBeenCalledWith(`[pds] skipping "${did}": endpoint_not_https`);
  });

  it('escapes a DID that would break the log line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await getPdsEndpoint('did:web:x\n[pds] forged')).toBeNull();
    expect(warn).toHaveBeenCalledWith('[pds] skipping "did:web:x\\n[pds] forged": invalid_did_web');
  });
});
