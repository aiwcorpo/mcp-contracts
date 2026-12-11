// Reference for the token that the gateway fetches for an intermediary: OAuth 2.0 client credentials, the cache, the single flight and what a
// 401 does to the cache. Used by test-vectors/intermediary-token.
import { hostDecision } from './address-policy.mjs';

export const MAX_RESPONSE_BYTES = 65536;
export const FAILURE_BACKOFF_SECONDS = 10;
const C2_REASONS = ['missing_token', 'malformed', 'alg_not_allowed', 'unknown_kid', 'bad_signature', 'wrong_issuer', 'wrong_audience', 'expired', 'not_yet_valid',
  'lifetime_too_long', 'replayed_jti', 'replay', 'request_id_mismatch', 'invalid_claims', 'test_key_not_allowed', 'jwks_unavailable', 'wrong_purpose',
  'service_token_not_allowed', 'tool_missing', 'tool_not_allowed', 'tool_mismatch', 'resource_missing', 'resource_not_allowed', 'resource_mismatch',
  'prompt_missing', 'prompt_not_allowed', 'prompt_mismatch', 'classification_missing', 'replay_store_unavailable'];

/**
 * The answer of the token endpoint: `response` is { status, redirect?, bodyBytes, body }. Accepted: 200 JSON with access_token (1..8192 characters
 * [!-~]), token_type Bearer in any case and expires_in an integer 1..86400 (absent means 60). A redirect, a larger body or anything else is
 * intermediary_token_rejected.
 */
export function tokenResponseDecision(response) {
  const rejected = { accepted: false, lastTokenError: 'intermediary_token_rejected' };
  if (response.redirect === true || response.status >= 300 && response.status < 400) return rejected;
  if (response.bodyBytes > MAX_RESPONSE_BYTES || response.status !== 200) return rejected;
  const body = response.body;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return rejected;
  if (typeof body.access_token !== 'string' || !/^[!-~]{1,8192}$/.test(body.access_token)) return rejected;
  if (typeof body.token_type !== 'string' || body.token_type.toLowerCase() !== 'bearer') return rejected;
  let expiresIn = 60;
  if (body.expires_in !== undefined) {
    if (!Number.isInteger(body.expires_in) || body.expires_in < 1 || body.expires_in > 86400) return rejected;
    expiresIn = body.expires_in;
  }
  return { accepted: true, expiresIn };
}

/** The token is cached for min(expires_in, 3600) - 30 s, at least 10 s; `ageSeconds` is the time since it was fetched. */
export function cacheDecision({ expiresIn, ageSeconds }) {
  const ttlSeconds = Math.max(10, Math.min(expiresIn, 3600) - 30);
  return { ttlSeconds, usable: ageSeconds < ttlSeconds };
}

/**
 * What a request does when it needs the token. One fetch per server at a time: parallel requests wait for it; after a failed fetch the next one
 * is at the earliest 10 s later and the requests meanwhile end as for a missing token (intermediary_token_failed).
 * `cached` is { expiresIn, ageSeconds } or null, `inFlight` a boolean, `secondsSinceFailure` a number or null.
 */
export function fetchPlan({ cached = null, inFlight = false, secondsSinceFailure = null }) {
  if (cached !== null && cacheDecision(cached).usable) return { action: 'use-cache' };
  if (inFlight) return { action: 'wait-for-fetch' };
  if (secondsSinceFailure !== null && secondsSinceFailure < FAILURE_BACKOFF_SECONDS) return { action: 'fail-without-token', lastError: 'intermediary_token_failed' };
  return { action: 'fetch' };
}

/**
 * Whether a 401 of the server clears the cache of the token. A 401 that is a refusal of C2 of the server (a reason of the receiver of C2 in the
 * body) does not: a wrong jwtHeader or a replay must not give one fetch at the identity provider of the intermediary for every call. A body without
 * such a reason, or with intermediary_token_missing or intermediary_token_invalid, does.
 */
export function on401({ body }) {
  const reason = body !== null && typeof body === 'object' ? (body.reason ?? body.error) : undefined;
  if (reason === 'intermediary_token_missing' || reason === 'intermediary_token_invalid') return { clearCache: true };
  return { clearCache: !C2_REASONS.includes(reason) };
}

/** Before the fetch: the file of the secret and the address rule for the host of tokenUrl (resolved addresses; the address rule with the operator list). */
export function fetchGate({ fileState, resolved, refused = [] }) {
  if (fileState === 'missing') return { fetch: false, lastTokenError: 'intermediary_secret_missing' };
  if (fileState === 'invalid') return { fetch: false, lastTokenError: 'intermediary_secret_invalid' };
  if (fileState === 'unbound') return { fetch: false, lastTokenError: 'intermediary_secret_unbound' };
  return hostDecision(resolved, refused).allowed ? { fetch: true } : { fetch: false, lastTokenError: 'intermediary_address_refused' };
}
