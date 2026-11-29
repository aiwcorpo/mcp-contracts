import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { compactVerify, importJWK } from 'jose';
import { createAjv, listJson, path, readJson, schemaValidator } from '../scripts/lib/contracts.mjs';

const SERVICE_METHODS = new Set(['initialize', 'server/discover', 'tools/list', 'resources/list', 'resources/templates/list', 'ping']);
const ajv = createAjv();
const validateClaims = schemaValidator(ajv, 'internal-jwt.schema.json');

// Server: initialize, server/discover (CC-069), tools/list, resources/list, resources/templates/list (CC-260), ping, POST /.well-known/mcp-policy-data.
// Broker: GET /v1/systems only (CC-030).
function serviceRequestAllowed(request, audience) {
  if (audience === 'mcp-credential-broker') return request.method === 'GET' && request.path === '/v1/systems';
  if (request.kind === 'jsonrpc') return SERVICE_METHODS.has(request.method);
  return purposeOf(request) !== 'call';
}

// GET /.well-known/mcp-manifest is served without authentication: no token is read, whatever the request carries.
function isOpenEndpoint(request) {
  return request.kind === 'http' && request.method === 'GET' && (request.path === '/.well-known/mcp-manifest' || /^\/s\/[^/]+\/\.well-known\/mcp-manifest$/.test(request.path));
}

// the optional token of an intermediary, checked after the internal JWT. `verifier.intermediary` is { issuer, jwks, audience }.
async function intermediaryReason(vector) {
  const { verifier, request } = vector;
  if (verifier.intermediary === undefined) return null;
  const token = request.intermediaryToken;
  if (!token) return 'intermediary_token_missing';
  try {
    const header = JSON.parse(Buffer.from(token.split('.')[0], 'base64url'));
    const jwk = readJson('test-vectors', verifier.intermediary.jwks).keys.find((k) => k.kid === header.kid);
    const { payload } = await compactVerify(token, await importJWK(jwk, 'ES256'), { algorithms: ['RS256', 'PS256', 'ES256'] });
    const claims = JSON.parse(Buffer.from(payload));
    const now = Date.parse(verifier.now) / 1000;
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== verifier.intermediary.issuer || !audiences.includes(verifier.intermediary.audience)) return 'intermediary_token_invalid';
    if (now > claims.exp + 30 || (claims.nbf !== undefined && claims.nbf > now + 30)) return 'intermediary_token_invalid';
    return null;
  } catch {
    return 'intermediary_token_invalid';
  }
}

// CC-249: the purpose an endpoint requires. Everything that is not the policy-data endpoint of a server is a call.
function purposeOf(request) {
  if (request.kind === 'http' && request.method === 'POST' && /^(\/s\/[^/]+)?\/\.well-known\/mcp-policy-data$/.test(request.path)) return 'policy-data';
  // POST and DELETE of the configuration of a foreign server at the connector.
  if (request.kind === 'http' && ['POST', 'DELETE'].includes(request.method) && /^\/s\/[^/]+\/\.well-known\/mcp-connector-config$/.test(request.path)) return 'connector-config';
  return 'call';
}

// Reference receiver for C2. Order of checks only decides which reason is reported for a token with
// several defects; every vector has exactly one defect.
async function verify(vector) {
  const { token, verifier, request } = vector;
  if (isOpenEndpoint(request)) return null;
  // with a header other than Authorization the internal JWT is read only from it: exactly one occurrence, a bare compact JWS. A token in
  // Authorization is never taken for the internal JWT (request.authorization is what arrived there).
  const customHeader = verifier.header !== undefined && verifier.header !== 'Authorization';
  if (!token) return 'missing_token';
  if (customHeader && (/\s/.test(token) || (request.headerOccurrences ?? 1) !== 1)) return 'malformed';
  const parts = token.split('.');
  if (parts.length !== 3) return 'malformed';
  const header = JSON.parse(Buffer.from(parts[0], 'base64url'));
  if (header.alg !== 'ES256') return 'alg_not_allowed';
  const jwks = readJson('test-vectors', verifier.jwks);
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) return 'unknown_kid';
  if (header.kid.startsWith('test-') && !verifier.allowTestKeys) return 'test_key_not_allowed';
  if (header.kid.startsWith('dev-') && !(verifier.allowTestKeys && verifier.devstackProfile === true)) return 'test_key_not_allowed';
  let claims;
  try {
    const { payload } = await compactVerify(token, await importJWK(jwk, 'ES256'), { algorithms: ['ES256'] });
    claims = JSON.parse(Buffer.from(payload));
  } catch {
    return 'bad_signature';
  }
  if (!validateClaims(claims)) return 'invalid_claims';
  // CC-226: the schema cannot tell the receiver; only the sidecar of an adapter accepts the classification claims.
  // The connector is a receiver in adapter mode for the classification of tools.
  if (('mcp_risk' in claims || 'mcp_action' in claims) && verifier.receiverMode !== 'adapter' && verifier.receiverMode !== 'connector') return 'invalid_claims';
  // a receiver of many servers (the connector) expects aud equal to the server of the path.
  const connector = verifier.receiverMode === 'connector';
  if (claims.iss !== verifier.issuer) return 'wrong_issuer';
  if (claims.aud !== (connector ? request.pathServerId : verifier.audience)) return 'wrong_audience';
  const now = Date.parse(verifier.now) / 1000;
  if (now > claims.exp + verifier.clockSkewSeconds) return 'expired';
  if (claims.iat > now + verifier.clockSkewSeconds) return 'not_yet_valid';
  if (claims.exp - claims.iat > verifier.maxLifetimeSeconds) return 'lifetime_too_long';
  if (verifier.seenJtis.includes(claims.jti)) return 'replayed_jti';
  if (claims.use !== purposeOf(request)) return 'wrong_purpose';
  const service = claims.sub === 'system:mcp-gateway';
  if (service && !serviceRequestAllowed(request, verifier.audience)) return 'service_token_not_allowed';
  if (request.xRequestId !== claims.rid) return 'request_id_mismatch';
  const toolCall = request.kind === 'jsonrpc' && request.method === 'tools/call';
  // Broker operations that serve one tool call: resolve and the authenticator checks of the gateway (CC-092).
  const resolve = request.kind === 'http' && (
    (request.method === 'POST' && ['/v1/credentials/resolve', '/v1/authenticator/verify', '/v1/authenticator/invalidate-codes'].includes(request.path))
    || (request.method === 'GET' && request.path === '/v1/authenticator'));
  // CC-260: resources/read carries resource == params.uri and no tool; the broker resolve carries exactly one of the two (the schema
  // already refuses both together); every other request carries neither.
  const resourceRead = request.kind === 'jsonrpc' && request.method === 'resources/read';
  // the claim prompt serves prompts/get at a receiver in connector mode (and the broker resolve that serves it); a native server never has it.
  const promptGet = request.kind === 'jsonrpc' && request.method === 'prompts/get';
  if (!service && claims.prompt !== undefined) {
    if (!connector && !resolve) return 'invalid_claims';
    if (connector && !promptGet) return 'prompt_not_allowed';
    if (connector && claims.prompt !== request.promptName) return 'prompt_mismatch';
  }
  if (!service && connector && promptGet && claims.prompt === undefined) return 'prompt_missing';
  if (!service) {
    if (claims.resource !== undefined && !resourceRead && !resolve) return 'resource_not_allowed';
    if (resourceRead && claims.resource === undefined) return 'resource_missing';
    if (resolve && claims.tool === undefined && claims.resource === undefined && claims.prompt === undefined) return 'tool_missing';
    if (toolCall && claims.tool === undefined) return 'tool_missing';
    if (!toolCall && !resolve && claims.tool !== undefined) return 'tool_not_allowed';
  }
  if (toolCall && claims.tool !== request.toolName) return 'tool_mismatch';
  if (resourceRead && claims.resource !== request.uri) return 'resource_mismatch';
  // CC-226: a sidecar of an adapter that gets a tools/call without the classification refuses it (fail-closed, as a tool without a classification counts as DESTRUCTIVE).
  if (verifier.receiverMode === 'adapter' && toolCall && claims.mcp_risk === undefined) return 'classification_missing';
  return intermediaryReason(vector);
}

const vectors = listJson('test-vectors', 'jwt');

test('files required by the ws-00 brief exist', () => {
  for (const name of ['valid', 'expired', 'wrong-aud', 'replayed-jti', 'bad-sig']) {
    assert.ok(existsSync(path('test-vectors', 'jwt', `${name}.json`)), name);
  }
});

test('every C2 rejection case is covered', () => {
  const reasons = new Set(vectors.map((v) => v.data.expected.reason).filter(Boolean));
  for (const reason of ['missing_token', 'bad_signature', 'unknown_kid', 'alg_not_allowed', 'wrong_issuer',
    'wrong_audience', 'expired', 'replayed_jti', 'service_token_not_allowed', 'tool_mismatch',
    'invalid_claims', 'lifetime_too_long', 'not_yet_valid', 'request_id_mismatch', 'tool_missing',
    'tool_not_allowed', 'test_key_not_allowed', 'wrong_purpose', 'resource_missing', 'resource_not_allowed', 'resource_mismatch',
    'prompt_missing', 'prompt_not_allowed', 'prompt_mismatch', 'intermediary_token_missing', 'intermediary_token_invalid']) {
    assert.ok(reasons.has(reason), `no vector for ${reason}`);
  }
});

for (const { name, data } of vectors) {
  test(`jwt/${name}`, async () => {
    const reason = await verify(data);
    if (data.expected.valid) {
      assert.equal(reason, null);
      assert.equal(data.expected.httpStatus, 200);
      if (data.token) assert.ok(validateClaims(data.claims), 'valid token must match internal-jwt.schema.json');
    } else {
      assert.equal(reason, data.expected.reason);
      assert.equal(data.expected.httpStatus, 401);
    }
  });
}
