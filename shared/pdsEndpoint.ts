// Resolving a DID to the PDS we may send requests to.
//
// DIDs reach us from other people's records (Constellation backlinks and the
// like), and so do their DID documents. Both decide where we send requests, so
// neither is trusted: a PDS endpoint must be a plain https origin on a public
// domain name, and a did:web must name such a domain.
//
// Name resolution is not checked here: a public name may still point at a
// private address. That check belongs to a later stage.
//
// Web APIs only, so the module runs in Node, Workers and browsers.

import { guardedFetch } from './guardedFetch.js';

export type EndpointRejection =
  | 'not_string'
  | 'invalid_url'
  | 'not_https'
  | 'userinfo'
  | 'ip_literal'
  | 'invalid_hostname'
  | 'single_label'
  | 'private_name'
  | 'path'
  | 'query'
  | 'fragment';

export type EndpointCheck = { ok: true; origin: string } | { ok: false; reason: EndpointRejection };

// Suffixes that never name a public host: special-use and reserved names, plus
// the ones home and corporate networks commonly use for themselves.
const PRIVATE_SUFFIXES = [
  'localhost',
  'localdomain',
  'local',
  'internal',
  'intranet',
  'lan',
  'home',
  'corp',
  'private',
  'arpa', // includes home.arpa and the reverse-lookup zones
  'test',
  'example',
  'invalid',
  'onion',
];

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LABEL = /^(?:[a-z][a-z0-9-]*[a-z0-9]|[a-z])$/;

/** Checks a hostname as normalised by the URL parser. */
function checkHostname(hostname: string): EndpointRejection | null {
  // IPv6 literals keep their brackets; the parser turns anything ending in a
  // numeric label (0x7f.1, 2130706433, ...) into dotted IPv4 or rejects it.
  if (hostname.startsWith('[')) return 'ip_literal';
  const labels = hostname.split('.');
  if (/^(?:0x[0-9a-f]*|[0-9]+)$/.test(labels[labels.length - 1])) return 'ip_literal';
  if (hostname.length > 253 || !labels.every((l) => LABEL.test(l))) return 'invalid_hostname';
  if (labels.length < 2) {
    return PRIVATE_SUFFIXES.includes(hostname) ? 'private_name' : 'single_label';
  }
  const top = labels[labels.length - 1];
  if (PRIVATE_SUFFIXES.includes(top)) return 'private_name';
  if (!TOP_LABEL.test(top)) return 'invalid_hostname';
  return null;
}

/**
 * Checks a PDS endpoint. Allowed: `https://` + public domain name + optional
 * port, with nothing after the host but an optional `/`. On success returns the
 * normalised origin (lower-case, punycode, default port dropped).
 */
export function checkPdsEndpoint(value: unknown): EndpointCheck {
  if (typeof value !== 'string') return { ok: false, reason: 'not_string' };
  // The URL parser silently drops tabs and newlines and reads `\` as `/`;
  // refuse such input instead of guessing what it meant.
  if (/[\s\\\u0000-\u001f\u007f]/.test(value)) return { ok: false, reason: 'invalid_url' };

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'not_https' };
  // An empty userinfo (`https://@host`) leaves no trace on the parsed URL.
  if (url.username || url.password || value.includes('@')) return { ok: false, reason: 'userinfo' };

  const hostReason = checkHostname(url.hostname);
  if (hostReason) return { ok: false, reason: hostReason };
  if (url.port === '0') return { ok: false, reason: 'invalid_url' };

  // Check the raw string too: the parser drops an empty `?` or `#`.
  if (url.hash || value.includes('#')) return { ok: false, reason: 'fragment' };
  if (url.search || value.includes('?')) return { ok: false, reason: 'query' };
  if (url.pathname !== '/') return { ok: false, reason: 'path' };

  return { ok: true, origin: url.origin };
}

/** The normalised origin of an allowed PDS endpoint, or null. */
export function validatePdsEndpoint(value: unknown): string | null {
  const check = checkPdsEndpoint(value);
  return check.ok ? check.origin : null;
}

const PLC_DID = /^did:plc:[a-z2-7]{24}$/;

/**
 * Where a did:web's document lives, or null when the DID is not one we accept.
 * Only a bare domain, with an optional port written as `%3A<port>`; path-based
 * did:webs (`did:web:host:path`) and any other escape are refused.
 */
export function didWebDocumentUrl(did: string): string | null {
  if (!did.startsWith('did:web:')) return null;
  const m = /^([a-zA-Z0-9.-]+)(?:%3[aA]([0-9]{1,5}))?$/.exec(did.slice('did:web:'.length));
  if (!m) return null;
  const [, host, port] = m;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return null;
  const origin = validatePdsEndpoint(`https://${host}${port !== undefined ? `:${port}` : ''}`);
  return origin ? `${origin}/.well-known/did.json` : null;
}

export type PdsResolution =
  | { ok: true; pds: string }
  | {
      ok: false;
      reason:
        | 'unsupported_did'
        | 'invalid_did_web'
        | 'doc_unavailable'
        | 'doc_id_mismatch'
        | 'no_pds_service'
        | `endpoint_${EndpointRejection}`;
    };

export interface ResolvePdsOptions {
  /** Fetch used for the DID document; defaults to the guarded fetch. */
  fetch?: typeof fetch;
  plcDirectory?: string;
}

/** Resolves a DID to its checked PDS origin, or says why it cannot. */
export async function resolvePdsEndpoint(did: string, options: ResolvePdsOptions = {}): Promise<PdsResolution> {
  const fetchFn = options.fetch ?? guardedFetch;
  let docUrl: string;
  if (did.startsWith('did:plc:')) {
    if (!PLC_DID.test(did)) return { ok: false, reason: 'unsupported_did' };
    docUrl = `${options.plcDirectory ?? 'https://plc.directory'}/${did}`;
  } else if (did.startsWith('did:web:')) {
    const url = didWebDocumentUrl(did);
    if (!url) return { ok: false, reason: 'invalid_did_web' };
    docUrl = url;
  } else {
    return { ok: false, reason: 'unsupported_did' };
  }

  let doc: any;
  try {
    const res = await fetchFn(docUrl, { headers: { accept: 'application/did+ld+json, application/json' } });
    if (!res.ok) return { ok: false, reason: 'doc_unavailable' };
    doc = await res.json();
  } catch {
    return { ok: false, reason: 'doc_unavailable' };
  }

  if (!doc || typeof doc !== 'object' || doc.id !== did) return { ok: false, reason: 'doc_id_mismatch' };
  const service = Array.isArray(doc.service)
    ? doc.service.find((s: any) => s?.type === 'AtprotoPersonalDataServer')
    : undefined;
  if (!service) return { ok: false, reason: 'no_pds_service' };
  const check = checkPdsEndpoint(service.serviceEndpoint);
  if (!check.ok) return { ok: false, reason: `endpoint_${check.reason}` };
  return { ok: true, pds: check.origin };
}

/** A DID quoted for a log line: escaped and length-capped, since it is outside input. */
function logSafe(did: string): string {
  return JSON.stringify(did.length > 200 ? `${did.slice(0, 200)}…` : did);
}

/**
 * The checked PDS origin of a DID, or null. A DID that does not resolve to an
 * allowed PDS is logged (DID and reason only) and treated like one without a PDS.
 */
export async function getPdsEndpoint(did: string, options?: ResolvePdsOptions): Promise<string | null> {
  const r = await resolvePdsEndpoint(did, options);
  if (r.ok) return r.pds;
  console.warn(`[pds] skipping ${logSafe(did)}: ${r.reason}`);
  return null;
}
