// Reference for systems of the adapter hub in the broker and for the parameters of a connection: the rules of a system write,
// the check of the values a user gives when connecting, what resolve returns and the X-MCP-Connection-Config header the gateway
// builds from it. test-vectors/hub-systems, hub-connection-values and connection-config-header pin it.
import canonicalize from 'canonicalize';
import { anchoredPattern, grammarViolation } from './manifest-rules.mjs';

export const HUB_TYPES = ['user-oauth', 'user-secret'];
export const PARAM_NAME = /^[a-z][A-Za-z0-9_]{0,31}$/;
export const PARAM_KINDS = ['host-label', 'origin', 'client-id'];
export const FORWARDED_KINDS = ['host-label', 'origin'];
export const MAX_PARAMS = 4;
export const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const CLIENT_ID = /^[!-~]{1,255}$/;
const CONNECTION_SECRET = /^[!-~]{1,1024}$/;
const POINTER = /^(?:\/[A-Za-z0-9_.~-]{1,64}){1,4}$/;
const SCOPE_PARAM = /^[a-z][a-z_]{0,31}$/;
const EXTRA_KEYS = ['access_type', 'prompt', 'owner', 'audience'];
const EXTRA_VALUE = /^[A-Za-z0-9._:-]{1,64}$/;
const OAUTH_PROFILE_FIELDS = ['pkce', 'tokenEndpointAuth', 'scopeParam', 'scopeSeparator', 'extraAuthorizeParams', 'tokenResponse', 'refresh'];
const WHOAMI_PROFILE_FIELDS = ['method', 'okPointer', 'headerFormat', 'url', 'accept'];
const PLACEHOLDER = /\{([^{}]*)\}/g;
export const HEADER = 'X-MCP-Connection-Config';
export const HEADER_MAX_BYTES = 4096;

const refuse = (reason) => ({ ok: false, status: 422, error: 'system_rejected', reason });
const invalid = (reason) => ({ ok: false, status: 400, error: 'invalid_request', reason });

function patternOk(pattern) {
  return typeof pattern === 'string' && pattern.length <= 200 && anchoredPattern(pattern) && grammarViolation(pattern) === null;
}

// The last label of a name must start with a letter, as every top-level domain does. A last label of digits (169.254.169.254, 127.1)
// or one starting with a digit (0x1, 0177) lets inet_aton style resolvers read the whole name as an IPv4 literal (0x7f.0x0.0x1).
const ipLikeLabel = (label) => !/^[a-z]/.test(label);
const FIXED_SUFFIX = /((?:\\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?){2,})\$$/;

/**
 * The fixed labels an origin pattern ends with (".my.crm.example.test"), or null. An origin pattern must end, at its top level and
 * right before $, with at least two literal labels, the last starting with a letter, so no value can leave that domain or be an IP literal.
 */
export function originFixedSuffix(pattern) {
  const match = FIXED_SUFFIX.exec(pattern);
  if (!match) return null;
  let backslashes = 0;
  for (let i = match.index - 1; i >= 0 && pattern[i] === '\\'; i--) backslashes++;
  if (backslashes % 2 === 1) return null;
  const suffix = match[1].replaceAll('\\.', '.');
  if (ipLikeLabel(suffix.slice(suffix.lastIndexOf('.') + 1))) return null;
  return suffix;
}

/** Placeholders of the host of an address, or null when one stands outside the host or is not a whole label left of two fixed labels. */
export function hostPlaceholders(url) {
  if (url === undefined) return [];
  const match = /^https:\/\/([^/?#]+)(.*)$/.exec(url);
  if (!match) return null;
  const [, authority, rest] = match;
  if (rest.includes('{') || rest.includes('}')) return null;
  const host = authority.replace(/:[0-9]{1,5}$/, '');
  if (host.includes('@') || /[{}]/.test(authority.slice(host.length))) return null;
  const labels = host.split('.');
  const names = [];
  let fixedRight = 0;
  for (let i = labels.length - 1; i >= 0 && !labels[i].includes('{'); i--) fixedRight++;
  for (const label of labels) {
    if (!label.includes('{') && !label.includes('}')) continue;
    const whole = /^\{([a-z][a-z0-9_]{0,31})\}$/.exec(label);
    if (!whole) return null;
    names.push(whole[1]);
  }
  if (names.length > 0) {
    const fixed = labels.slice(labels.length - fixedRight);
    if (fixedRight < 2 || !fixed.every((label) => DNS_LABEL.test(label)) || ipLikeLabel(fixed[fixed.length - 1])) return null;
  }
  return names;
}

function oauthProfileDecision(oauth) {
  const has = (field) => oauth[field] !== undefined;
  if (has('pkce') && !['S256', 'none'].includes(oauth.pkce)) return 'oauth_profile_invalid';
  if (has('tokenEndpointAuth') && !['client_secret_post', 'client_secret_basic', 'none'].includes(oauth.tokenEndpointAuth)) return 'oauth_profile_invalid';
  if (oauth.tokenEndpointAuth === 'none' && oauth.pkce === 'none') return 'oauth_profile_invalid';
  if (has('scopeParam') && !SCOPE_PARAM.test(oauth.scopeParam)) return 'oauth_profile_invalid';
  if (has('scopeSeparator') && ![' ', ','].includes(oauth.scopeSeparator)) return 'oauth_profile_invalid';
  if (has('extraAuthorizeParams')) {
    const entries = Object.entries(oauth.extraAuthorizeParams);
    if (entries.length > 4 || entries.some(([k, v]) => !EXTRA_KEYS.includes(k) || typeof v !== 'string' || !EXTRA_VALUE.test(v))) return 'oauth_profile_invalid';
  }
  if (has('tokenResponse') && Object.values(oauth.tokenResponse).some((p) => typeof p !== 'string' || !POINTER.test(p))) return 'oauth_profile_invalid';
  if (has('refresh') && !['required', 'optional', 'none'].includes(oauth.refresh)) return 'oauth_profile_invalid';
  return null;
}

function connectionDecision(body) {
  const params = Object.entries(body.connection ?? {});
  if (params.length > MAX_PARAMS) return 'connection_param_invalid';
  for (const [name, param] of params) {
    if (!PARAM_NAME.test(name) || !PARAM_KINDS.includes(param.kind)) return 'connection_param_invalid';
    if (param.kind === 'client-id' ? param.pattern !== undefined : !patternOk(param.pattern)) return 'connection_param_invalid';
    if (param.kind === 'origin' && originFixedSuffix(param.pattern) === null) return 'connection_param_invalid';
  }
  const clientIds = params.filter(([, p]) => p.kind === 'client-id');
  if (clientIds.length > 1) return 'connection_param_invalid';
  if (clientIds.length === 1) {
    if (!(body.supportedTypes ?? []).includes('user-oauth')) return 'connection_param_invalid';
    if (body.oauth?.clientId !== undefined || body.oauth?.clientSecret !== undefined) return 'connection_param_invalid';
  } else if (body.oauth !== undefined && body.oauth.clientId === undefined) {
    return 'oauth_required';
  }
  const addresses = [body.baseUrl, body.revokeUrl, body.oauth?.authorizeUrl, body.oauth?.tokenUrl, body.whoami?.url];
  const used = new Set();
  for (const url of addresses) {
    const names = hostPlaceholders(url);
    if (names === null) return 'connection_param_invalid';
    names.forEach((n) => used.add(n));
  }
  for (const name of used) {
    if (body.connection?.[name]?.kind !== 'host-label') return 'connection_param_invalid';
  }
  for (const [name, param] of params) {
    if (param.kind === 'host-label' && !used.has(name)) return 'connection_param_invalid';
  }
  return null;
}

/**
 * The first refusal of a write of a system for what the adapter hub adds, or { ok: true }. Fields of the OAuth profile, the whoami
 * profile and connection belong to the adapter hub only; mcp-foreign and the built-in adapters keep their rules.
 */
export function hubSystemDecision({ body }) {
  const types = body.supportedTypes ?? [];
  const profileFields = OAUTH_PROFILE_FIELDS.some((f) => body.oauth?.[f] !== undefined);
  const whoamiFields = WHOAMI_PROFILE_FIELDS.some((f) => body.whoami?.[f] !== undefined);
  if (body.adapter !== 'hub') {
    if (profileFields || whoamiFields) return refuse('oauth_profile_invalid');
    if (body.connection !== undefined) return refuse('connection_param_invalid');
    // The schema no longer requires clientId (a hub system may take it per account); every other adapter still needs it.
    if (body.oauth !== undefined && body.oauth.clientId === undefined) return refuse('oauth_required');
    return { ok: true };
  }
  if (types.length === 0 || types.some((t) => !HUB_TYPES.includes(t))) return refuse('credential_type_not_supported_by_adapter');
  if (types.includes('user-oauth') && body.whoami === undefined) return refuse('whoami_required');
  if (body.oauth !== undefined && !types.includes('user-oauth')) return refuse('oauth_profile_invalid');
  if (body.oauth !== undefined) {
    const reason = oauthProfileDecision(body.oauth);
    if (reason) return refuse(reason);
  }
  if (body.whoami !== undefined) {
    const w = body.whoami;
    if (w.method !== undefined && !['GET', 'POST'].includes(w.method)) return refuse('oauth_profile_invalid');
    if (w.okPointer !== undefined && !POINTER.test(w.okPointer)) return refuse('oauth_profile_invalid');
    if (w.headerFormat !== undefined) {
      const once = w.headerFormat.split('{credential}').length === 2;
      if (!once || w.headerFormat.length > 64 || !/^[A-Za-z -]*$/.test(w.headerFormat.replace('{credential}', ''))) return refuse('oauth_profile_invalid');
    }
    if (w.url !== undefined && !/^https:\/\//.test(w.url)) return refuse('oauth_profile_invalid');
    if (w.accept !== undefined && !/^[a-z]+\/[A-Za-z0-9.+-]{1,100}$/.test(w.accept)) return refuse('oauth_profile_invalid');
  }
  const reason = connectionDecision(body);
  if (reason) return refuse(reason);
  return { ok: true };
}

function originOk(value, pattern) {
  const match = /^https:\/\/([a-z0-9.-]{1,253})(?::([0-9]{1,5}))?$/.exec(value);
  if (!match || value.length > 255) return false;
  const [, host, port] = match;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return false;
  const labels = host.split('.');
  if (!labels.every((label) => DNS_LABEL.test(label)) || labels.length < 3 || ipLikeLabel(labels[labels.length - 1])) return false;
  const suffix = originFixedSuffix(pattern);
  return suffix !== null && host.endsWith(suffix) && new RegExp(pattern).test(host);
}

/**
 * The check of the values of a connection in the OAuth start and in the PUT of a secret (C4). `declared` is the connection of the
 * system. Exactly the declared names; a host-label is one DNS label matching its pattern, an origin is https://host[:port] whose host
 * matches its pattern, a client-id is visible ASCII. connectionSecret goes with a client-id of a confidential client and nowhere else.
 */
export function connectionValuesDecision({ declared = {}, values, connectionSecret, tokenEndpointAuth = 'client_secret_post', operation = 'oauth-start' }) {
  const given = values ?? {};
  const names = Object.keys(declared).sort();
  if (Object.keys(given).sort().join(',') !== names.join(',')) return invalid('connection_values_invalid');
  for (const name of names) {
    const value = given[name];
    const param = declared[name];
    if (typeof value !== 'string') return invalid('connection_values_invalid');
    if (param.kind === 'host-label' && !(DNS_LABEL.test(value) && new RegExp(param.pattern).test(value))) return invalid('connection_values_invalid');
    if (param.kind === 'origin' && !originOk(value, param.pattern)) return invalid('connection_values_invalid');
    if (param.kind === 'client-id' && !CLIENT_ID.test(value)) return invalid('connection_values_invalid');
  }
  const clientId = names.some((n) => declared[n].kind === 'client-id');
  const secretNeeded = clientId && operation === 'oauth-start' && tokenEndpointAuth !== 'none';
  if (secretNeeded && (typeof connectionSecret !== 'string' || !CONNECTION_SECRET.test(connectionSecret))) return invalid('connection_secret_required');
  if (!secretNeeded && connectionSecret !== undefined) return invalid('connection_secret_not_applicable');
  return { ok: true };
}

/** What resolve returns in ResolvedCredential.connection: only forwarded kinds, absent when nothing is forwarded. */
export function resolvedConnection({ declared = {}, values = {} }) {
  const forwarded = Object.keys(declared).sort().filter((n) => FORWARDED_KINDS.includes(declared[n].kind));
  if (forwarded.length === 0) return { connection: null };
  return { connection: Object.fromEntries(forwarded.map((n) => [n, values[n]])) };
}

/**
 * The X-MCP-Connection-Config header of a request of the gateway to a server: the canonical JSON (RFC 8785) of
 * ResolvedCredential.connection of the resolve made for this request, or no header. What the client sent in a header of that
 * name is never used and never forwarded; a request without a resolved credential carries no header.
 */
export function connectionConfigHeader({ resolved }) {
  const connection = resolved?.connection;
  if (connection === undefined || connection === null || Object.keys(connection).length === 0) return { header: null };
  const value = canonicalize(connection);
  if (Buffer.byteLength(value, 'utf8') > HEADER_MAX_BYTES || !/^[ -~]*$/.test(value)) return { header: null, error: 'internal_error' };
  return { header: value };
}

/** A receiver (the hub) reads the header: a JSON object of strings, only the declared names, the same checks as the broker. */
export function connectionConfigRead({ header, declared = {} }) {
  if (header === undefined || header === null) return Object.keys(declared).length === 0 ? { ok: true, values: {} } : { ok: false, reason: 'connection_required' };
  if (Buffer.byteLength(header, 'utf8') > HEADER_MAX_BYTES) return { ok: false, reason: 'connection_config_invalid' };
  let parsed;
  try {
    parsed = JSON.parse(header);
  } catch {
    return { ok: false, reason: 'connection_config_invalid' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, reason: 'connection_config_invalid' };
  const forwarded = Object.fromEntries(Object.entries(declared).filter(([, p]) => FORWARDED_KINDS.includes(p.kind)));
  const check = connectionValuesDecision({ declared: forwarded, values: parsed, operation: 'read' });
  return check.ok ? { ok: true, values: parsed } : { ok: false, reason: 'connection_config_invalid' };
}
