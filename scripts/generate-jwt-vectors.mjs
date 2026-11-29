// Generates test-vectors/jwt. ES256 signatures are randomized, so re-running rewrites every token;
// tests never regenerate, they verify the committed tokens. `--only-new` writes only the vectors of the block marked
// "new" below (CC-260) and leaves every existing file alone.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair, importJWK } from 'jose';
import { path, readJson } from './lib/contracts.mjs';

const ISSUER = 'https://mcp-gateway.internal';
const T0 = Date.parse('2026-10-26T12:00:00Z') / 1000;
const key = (name) => readJson('test-vectors', 'keys', `${name}.NOT-FOR-PRODUCTION.private.jwk.json`);

const iso = (epoch) => new Date(epoch * 1000).toISOString().replace('.000Z', 'Z');
const b64url = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');

function userClaims(overrides = {}) {
  return {
    iss: ISSUER,
    aud: 'mcp-jira',
    use: 'call',
    sub: '6f1c2a9e-4d4b-4c51-9a53-1e0f0c7d2b11',
    usr: 'jkowalski',
    grp: ['mcp-jira-read', 'mcp-jira-write', 'mcp-jira-proj-ABC'],
    azp: 'claude-code',
    tool: 'get_issue',
    rid: USER_RID,
    prv: 41,
    iat: T0,
    exp: T0 + 60,
    jti: '0192d1b2-7c3a-7f00-9a11-000000000001',
    ...overrides,
  };
}

function serviceClaims(overrides = {}) {
  return {
    iss: ISSUER,
    aud: 'mcp-jira',
    use: 'call',
    sub: 'system:mcp-gateway',
    grp: [],
    rid: SERVICE_RID,
    prv: 41,
    iat: T0,
    exp: T0 + 60,
    jti: '0192d1b2-7c3a-7f00-9a11-000000000002',
    ...overrides,
  };
}

async function sign(claims, keyName, header = {}) {
  const jwk = key(keyName);
  const protectedHeader = { alg: 'ES256', kid: jwk.kid, typ: 'JWT', ...header };
  return new SignJWT(claims).setProtectedHeader(protectedHeader).sign(await importJWK(jwk, 'ES256'));
}

const USER_RID = '0192d1b2-7c3a-7d4e-8f10-2a3b4c5d6e7f';
const SERVICE_RID = '0192d1b2-7c3a-7d4e-8f10-2a3b4c5d6e80';
// xRequestId is the X-Request-Id header sent with the token; receivers require it to equal rid.
const toolsCall = (name, xRequestId = USER_RID) => ({ kind: 'jsonrpc', method: 'tools/call', toolName: name, xRequestId });
const rpc = (method, xRequestId = SERVICE_RID) => ({ kind: 'jsonrpc', method, xRequestId });
const resourcesRead = (uri, xRequestId = USER_RID) => ({ kind: 'jsonrpc', method: 'resources/read', uri, xRequestId });
const http = (method, path, xRequestId = USER_RID) => ({ kind: 'http', method, path, xRequestId });

function verifier(overrides = {}) {
  return {
    issuer: ISSUER,
    audience: 'mcp-jira',
    jwks: 'keys/test-gateway-jwks.json',
    now: iso(T0 + 10),
    clockSkewSeconds: 30,
    maxLifetimeSeconds: 60,
    seenJtis: [],
    // The vectors are signed with published test keys (kid test-*); production receivers reject them (CC-044), and so they do
    // kids starting with dev- (CC-137).
    allowTestKeys: true,
    ...overrides,
  };
}

function decode(token) {
  if (!token) return { header: null, claims: null };
  const [h, p] = token.replace(/^Bearer /, '').split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), claims: JSON.parse(Buffer.from(p, 'base64url')) };
}

const vectors = [];
let fresh = false;
const add = async (name, description, { token, request, verifierOverrides, valid, reason }) => {
  vectors.push({ name, description, token, request, verifier: verifier(verifierOverrides), valid, reason, fresh });
};

await add('valid', 'User variant for tools/call, signed with active key A.', {
  token: await sign(userClaims(), 'test-gateway-jwt-a'), request: toolsCall('get_issue'), valid: true });
await add('valid-second-kid', 'Signed with active key B; both kids of the JWKS must be accepted during rotation.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000003' }), 'test-gateway-jwt-b'),
  request: toolsCall('get_issue'), valid: true });
await add('valid-within-skew', 'Verified 29 s after exp; inside the 30 s clock skew.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000004' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: { now: iso(T0 + 60 + 29) }, valid: true });
await add('valid-mfa', 'DESTRUCTIVE call with the mfa claim (seconds since the last MFA authentication).', {
  token: await sign(userClaims({ mfa: 120, tool: 'delete_issue', jti: '0192d1b2-7c3a-7f00-9a11-000000000005' }), 'test-gateway-jwt-a'),
  request: toolsCall('delete_issue'), valid: true });
await add('valid-tools-call-input-responses', 'Retry of tools/call with inputResponses after an InputRequiredResult (MRTR, MCP 2026-07-28): an ordinary tools/call with a fresh token and tool == params.name (CC-069).', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000061' }), 'test-gateway-jwt-a'),
  request: { ...toolsCall('get_issue'), inputResponses: true }, valid: true });
await add('valid-broker', 'User variant sent to the credential broker for resolve.', {
  token: await sign(userClaims({ aud: 'mcp-credential-broker', jti: '0192d1b2-7c3a-7f00-9a11-000000000006' }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'),
  verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
for (const [suffix, request, jti] of [
  ['initialize', rpc('initialize', USER_RID), '40'],
  ['tools-list', rpc('tools/list', USER_RID), '41'],
  ['ping', rpc('ping', USER_RID), '42'],
  ['discover', rpc('server/discover', USER_RID), '55'],
  ['subscriptions-listen', rpc('subscriptions/listen', USER_RID), '56'],
]) {
  const claims = userClaims({ jti: `0192d1b2-7c3a-7f00-9a11-0000000000${jti}` });
  delete claims.tool;
  await add(`valid-user-variant-${suffix}`, `User variant without tool is accepted for ${request.method} ${request.path ?? ''}`.trim() + ' (CC-033, CC-038).', {
    token: await sign(claims, 'test-gateway-jwt-a'), request, valid: true });
}
await add('valid-service-broker-systems', 'Service variant accepted by the broker only for GET /v1/systems (CC-030).', {
  token: await sign(serviceClaims({ aud: 'mcp-credential-broker', jti: '0192d1b2-7c3a-7f00-9a11-000000000044' }), 'test-gateway-jwt-a'),
  request: http('GET', '/v1/systems', SERVICE_RID), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
for (const [suffix, request, jti, use] of [
  ['initialize', rpc('initialize'), '10'],
  ['tools-list', rpc('tools/list'), '11'],
  ['ping', rpc('ping'), '12'],
  ['policy-data', http('POST', '/.well-known/mcp-policy-data', SERVICE_RID), '15', 'policy-data'],
  ['discover', rpc('server/discover'), '14'],
]) {
  await add(`valid-service-${suffix}`, `Service variant accepted for ${request.method} ${request.path ?? ''}`.trim() + '.', {
    token: await sign(serviceClaims({ jti: `0192d1b2-7c3a-7f00-9a11-0000000000${jti}`, ...(use && { use }) }), 'test-gateway-jwt-a'),
    request, valid: true });
}

await add('missing-token', 'No Authorization header on a protected endpoint (the manifest is the exception, it is open). Never anonymous.', {
  token: null, request: toolsCall('get_issue'), valid: false, reason: 'missing_token' });
await add('expired', 'Verified 31 s after exp; outside the 30 s clock skew.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000020' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: { now: iso(T0 + 60 + 31) }, valid: false, reason: 'expired' });
await add('wrong-aud', 'Token for mcp-confluence presented to mcp-jira.', {
  token: await sign(userClaims({ aud: 'mcp-confluence', jti: '0192d1b2-7c3a-7f00-9a11-000000000021' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'wrong_audience' });
await add('aud-array', 'aud as an array that contains the receiver; C2 defines aud as a single string.', {
  token: await sign(userClaims({ aud: ['mcp-jira', 'mcp-confluence'], jti: '0192d1b2-7c3a-7f00-9a11-000000000022' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('wrong-iss', 'Issuer is not the configured gateway issuer.', {
  token: await sign(userClaims({ iss: 'https://mcp-gateway-rogue.internal', jti: '0192d1b2-7c3a-7f00-9a11-000000000023' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'wrong_issuer' });
const replayedJti = '0192d1b2-7c3a-7f00-9a11-000000000024';
await add('replayed-jti', 'Valid token whose jti was already accepted within its validity window.', {
  token: await sign(userClaims({ jti: replayedJti }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: { seenJtis: [replayedJti] }, valid: false, reason: 'replayed_jti' });
await add('bad-sig', 'Signed by a key outside the JWKS while claiming kid of key A.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000025' }), 'test-attacker-jwt', { kid: 'test-gw-2026-10-a' }),
  request: toolsCall('get_issue'), valid: false, reason: 'bad_signature' });
{
  const original = await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000026' }), 'test-gateway-jwt-a');
  const [h, , s] = original.split('.');
  const forged = userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000026', grp: ['mcp-jira-read', 'mcp-jira-destructive'] });
  await add('tampered-payload', 'Payload changed after signing (group added); signature no longer matches.', {
    token: `${h}.${b64url(forged)}.${s}`, request: toolsCall('get_issue'), valid: false, reason: 'bad_signature' });
}
await add('unknown-kid', 'kid not present in the gateway JWKS.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000027' }), 'test-attacker-jwt'),
  request: toolsCall('get_issue'), valid: false, reason: 'unknown_kid' });
{
  const header = { alg: 'none', typ: 'JWT', kid: 'test-gw-2026-10-a' };
  await add('alg-none', 'Unsigned token (alg none).', {
    token: `${b64url(header)}.${b64url(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000028' }))}.`,
    request: toolsCall('get_issue'), valid: false, reason: 'alg_not_allowed' });
}
{
  const header = { alg: 'HS256', typ: 'JWT', kid: 'test-gw-2026-10-a' };
  const input = `${b64url(header)}.${b64url(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000029' }))}`;
  const secret = readFileSync(path('test-vectors', 'keys', 'test-gateway-jwt-a.public.pem'));
  const mac = createHmac('sha256', secret).update(input).digest('base64url');
  await add('alg-hs256', 'Algorithm confusion: HS256 with the public key PEM of key A as the HMAC secret.', {
    token: `${input}.${mac}`, request: toolsCall('get_issue'), valid: false, reason: 'alg_not_allowed' });
}
await add('lifetime-too-long', 'exp - iat = 3600 s, above the 60 s limit of C2 (CC-003).', {
  token: await sign(userClaims({ exp: T0 + 3600, jti: '0192d1b2-7c3a-7f00-9a11-000000000030' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'lifetime_too_long' });
await add('issued-in-future', 'iat 120 s after the verifier clock, beyond the 30 s skew (CC-003).', {
  token: await sign(userClaims({ iat: T0 + 130, exp: T0 + 190, jti: '0192d1b2-7c3a-7f00-9a11-000000000031' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'not_yet_valid' });
{
  const claims = userClaims();
  delete claims.jti;
  await add('missing-jti', 'No jti; replay protection is impossible.', {
    token: await sign(claims, 'test-gateway-jwt-a'), request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
}
await add('service-variant-tools-call', 'Service variant used for tools/call; only allowed for initialize, server/discover, tools/list, ping and the two well-known endpoints.', {
  token: await sign(serviceClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000032' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue', SERVICE_RID), valid: false, reason: 'service_token_not_allowed' });
await add('service-variant-broker', 'Service variant sent to the broker resolve endpoint, which needs a user.', {
  token: await sign(serviceClaims({ aud: 'mcp-credential-broker', jti: '0192d1b2-7c3a-7f00-9a11-000000000033' }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve', SERVICE_RID),
  verifierOverrides: { audience: 'mcp-credential-broker' }, valid: false, reason: 'service_token_not_allowed' });
await add('server-token-at-broker', 'Token issued for mcp-jira presented to the broker.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000045' }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker' },
  valid: false, reason: 'wrong_audience' });
await add('request-id-mismatch', 'X-Request-Id header differs from rid; the correlation id must not be replaced on the way.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000046' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue', '0192d1b2-7c3a-7d4e-8f10-ffffffffffff'), valid: false, reason: 'request_id_mismatch' });
await add('user-variant-tools-list-with-tool', 'tool claim on a tools/list request; tool is present only for tools/call (CC-038).', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000050' }), 'test-gateway-jwt-a'),
  request: rpc('tools/list', USER_RID), valid: false, reason: 'tool_not_allowed' });
{
  const claims = userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000051' });
  delete claims.tool;
  await add('user-variant-discover-with-tool', 'tool claim on server/discover (MCP 2026-07-28); tool is present only for tools/call (CC-069).', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000057' }), 'test-gateway-jwt-a'),
  request: rpc('server/discover', USER_RID), valid: false, reason: 'tool_not_allowed' });
await add('user-variant-subscriptions-listen-with-tool', 'tool claim on subscriptions/listen (MCP 2026-07-28) (CC-069).', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000058' }), 'test-gateway-jwt-a'),
  request: rpc('subscriptions/listen', USER_RID), valid: false, reason: 'tool_not_allowed' });
await add('service-variant-subscriptions-listen', 'Service variant used for subscriptions/listen; the stream belongs to a user, so only the user variant is accepted (CC-069).', {
  token: await sign(serviceClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000059' }), 'test-gateway-jwt-a'),
  request: rpc('subscriptions/listen'), valid: false, reason: 'service_token_not_allowed' });
await add('service-variant-other-notification', 'Service variant used for notifications/initialized; the service variant exists only without a session, requests of a session carry the user variant (CC-070).', {
  token: await sign(serviceClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000060' }), 'test-gateway-jwt-a'),
  request: rpc('notifications/initialized'), valid: false, reason: 'service_token_not_allowed' });
await add('tools-call-without-tool', 'tools/call with a user token that has no tool claim (CC-038).', {
    token: await sign(claims, 'test-gateway-jwt-a'), request: toolsCall('get_issue'), valid: false, reason: 'tool_missing' });
}
{
  const claims = userClaims({ aud: 'mcp-credential-broker', jti: '0192d1b2-7c3a-7f00-9a11-000000000052' });
  delete claims.tool;
  await add('broker-resolve-without-tool', 'resolve needs the tool the credential is for (CC-038).', {
    token: await sign(claims, 'test-gateway-jwt-a'), request: http('POST', '/v1/credentials/resolve'),
    verifierOverrides: { audience: 'mcp-credential-broker' }, valid: false, reason: 'tool_missing' });
}
await add('valid-broker-authenticator-verify', 'POST /v1/authenticator/verify: user variant with the tool whose call is being confirmed (CC-092).', {
  token: await sign(userClaims({ aud: 'mcp-credential-broker', tool: 'delete_issue', jti: '0192d1b2-7c3a-7f00-9a11-000000000071' }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/authenticator/verify'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
await add('valid-broker-authenticator-status', 'GET /v1/authenticator from the gateway: user variant with tool (CC-092).', {
  token: await sign(userClaims({ aud: 'mcp-credential-broker', tool: 'delete_issue', jti: '0192d1b2-7c3a-7f00-9a11-000000000072' }), 'test-gateway-jwt-a'),
  request: http('GET', '/v1/authenticator'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
{
  const claims = userClaims({ aud: 'mcp-credential-broker', jti: '0192d1b2-7c3a-7f00-9a11-000000000073' });
  delete claims.tool;
  await add('broker-authenticator-verify-without-tool', 'verify needs the tool being confirmed, like resolve (CC-092).', {
    token: await sign(claims, 'test-gateway-jwt-a'), request: http('POST', '/v1/authenticator/verify'),
    verifierOverrides: { audience: 'mcp-credential-broker' }, valid: false, reason: 'tool_missing' });
}
await add('service-variant-broker-authenticator', 'Service variant sent to verify; the broker accepts it only for GET /v1/systems (CC-092).', {
  token: await sign(serviceClaims({ aud: 'mcp-credential-broker', jti: '0192d1b2-7c3a-7f00-9a11-000000000074' }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/authenticator/verify', SERVICE_RID), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: false, reason: 'service_token_not_allowed' });
await add('valid-broker-authenticator-invalidate-codes', 'POST /v1/authenticator/invalidate-codes (owner cancelled): user variant with the tool of the cancelled operation (CC-128).', {
  token: await sign(userClaims({ aud: 'mcp-credential-broker', tool: 'delete_issue', jti: '0192d1b2-7c3a-7f00-9a11-000000000075' }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/authenticator/invalidate-codes'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
{
  const claims = userClaims({ aud: 'mcp-credential-broker', jti: '0192d1b2-7c3a-7f00-9a11-000000000076' });
  delete claims.tool;
  await add('broker-authenticator-invalidate-codes-without-tool', 'invalidate-codes needs the tool of the cancelled operation, like verify (CC-128).', {
    token: await sign(claims, 'test-gateway-jwt-a'), request: http('POST', '/v1/authenticator/invalidate-codes'),
    verifierOverrides: { audience: 'mcp-credential-broker' }, valid: false, reason: 'tool_missing' });
}
await add('test-kid-rejected-by-default', 'Otherwise valid token signed with a published test key; a receiver without allowTestKeys rejects it (CC-044).', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000053' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: { allowTestKeys: false }, valid: false, reason: 'test_key_not_allowed' });
// A key of a dev stack: generated here, only its public half is kept (keys/dev-gateway-jwks.json), so it is not one of the published
// test keys and only the dev- rule (CC-137) can refuse a token signed with it.
const devPair = await generateKeyPair('ES256', { extractable: true });
const devPublic = { ...(await exportJWK(devPair.publicKey)), kid: 'dev-gw-2026-10-a', alg: 'ES256', use: 'sig' };
if (!process.argv.includes('--only-new')) writeFileSync(path('test-vectors', 'keys', 'dev-gateway-jwks.json'), JSON.stringify({ keys: [devPublic] }, null, 2) + '\n');
const signWithDevKey = (claims) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'dev-gw-2026-10-a', typ: 'JWT' }).sign(devPair.privateKey);
await add('dev-kid-rejected-by-default', 'Otherwise valid token whose kid starts with dev- (signed with a key of a dev stack that is not one of the published test keys); a receiver that is not in dev mode (devstack profile and allowTestKeys) rejects it (CC-137).', {
  token: await signWithDevKey(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000091' })),
  request: toolsCall('get_issue'), verifierOverrides: { jwks: 'keys/dev-gateway-jwks.json', allowTestKeys: false, devstackProfile: false }, valid: false, reason: 'test_key_not_allowed' });
await add('dev-kid-rejected-without-devstack-profile', 'allowTestKeys alone (a unit test setting) does not make a dev- key acceptable: dev mode needs the devstack profile too (CC-137).', {
  token: await signWithDevKey(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000093' })),
  request: toolsCall('get_issue'), verifierOverrides: { jwks: 'keys/dev-gateway-jwks.json', allowTestKeys: true, devstackProfile: false }, valid: false, reason: 'test_key_not_allowed' });
await add('valid-dev-kid-in-dev-mode', 'The same token accepted in dev mode: the devstack profile and allowTestKeys together (CC-137).', {
  token: await signWithDevKey(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000092' })),
  request: toolsCall('get_issue'), verifierOverrides: { jwks: 'keys/dev-gateway-jwks.json', allowTestKeys: true, devstackProfile: true }, valid: true });
await add('removed-vs-claim', 'vs (slug of a saved link) no longer exists in the claims; a token that carries it is rejected as invalid_claims (CC-173).', {
  token: await sign(userClaims({ vs: 'team-a-dev', jti: '0192d1b2-7c3a-7f00-9a11-000000000047' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('removed-vsc-claim', 'vsc (narrowing of a saved link) no longer exists in the claims; rejected as invalid_claims (CC-173).', {
  token: await sign(userClaims({ vsc: { jiraProjects: ['ABC'] }, jti: '0192d1b2-7c3a-7f00-9a11-000000000048' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('removed-vs-and-vsc-claims', 'A token of a 4.x gateway that went through a link: vs together with vsc; rejected as invalid_claims (CC-173).', {
  token: await sign(userClaims({ vs: 'team-a-dev', vsc: { jiraProjects: ['ABC'] }, jti: '0192d1b2-7c3a-7f00-9a11-000000000054' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
const ADAPTER = { receiverMode: 'adapter' };
await add('valid-adapter-classification', 'tools/call for the sidecar of an adapter: the gateway adds the classification of the administrator from the registry as mcp_risk and mcp_action (CC-226).', {
  token: await sign(userClaims({ mcp_risk: 'READ_ONLY', mcp_action: 'read', jti: '0192d1b2-7c3a-7f00-9a11-000000000094' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: ADAPTER, valid: true });
await add('classification-missing-at-adapter', 'tools/call at the sidecar of an adapter without mcp_risk and mcp_action (an older gateway or a mode mismatch): the sidecar refuses the call, fail-closed (CC-226).', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000100' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: ADAPTER, valid: false, reason: 'classification_missing' });
await add('classification-at-native-server', 'The same token at a native server: only the sidecar of an adapter accepts mcp_risk and mcp_action, any other receiver rejects them as invalid_claims (CC-226).', {
  token: await sign(userClaims({ mcp_risk: 'READ_ONLY', mcp_action: 'read', jti: '0192d1b2-7c3a-7f00-9a11-000000000097' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: { receiverMode: 'native' }, valid: false, reason: 'invalid_claims' });
await add('classification-at-broker', 'mcp_risk and mcp_action in a token for the credential broker: rejected as invalid_claims (CC-226).', {
  token: await sign(userClaims({ aud: 'mcp-credential-broker', mcp_risk: 'READ_ONLY', mcp_action: 'read', jti: '0192d1b2-7c3a-7f00-9a11-000000000098' }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker', receiverMode: 'broker' }, valid: false, reason: 'invalid_claims' });
await add('classification-risk-without-action', 'mcp_risk without mcp_action: the two claims come together or not at all (CC-226); rejected as invalid_claims.', {
  token: await sign(userClaims({ mcp_risk: 'READ_ONLY', jti: '0192d1b2-7c3a-7f00-9a11-000000000095' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: ADAPTER, valid: false, reason: 'invalid_claims' });
await add('classification-without-tool', 'mcp_risk and mcp_action without tool: the classification belongs to a tools/call, so it needs the tool claim (CC-226); rejected as invalid_claims.', {
  token: await sign(userClaims({ mcp_risk: 'READ_ONLY', mcp_action: 'read', tool: undefined, jti: '0192d1b2-7c3a-7f00-9a11-000000000096' }), 'test-gateway-jwt-a'),
  request: rpc('tools/list', USER_RID), verifierOverrides: ADAPTER, valid: false, reason: 'invalid_claims' });
await add('classification-pair-does-not-fit', 'READ_ONLY with delete: risk and action must fit each other as in approveTool (CC-207, CC-226); rejected as invalid_claims.', {
  token: await sign(userClaims({ mcp_risk: 'READ_ONLY', mcp_action: 'delete', jti: '0192d1b2-7c3a-7f00-9a11-000000000099' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: ADAPTER, valid: false, reason: 'invalid_claims' });
// Purpose separation (CC-249): the claim use must be the purpose of the endpoint, whatever else is valid.
// GET /.well-known/mcp-manifest is open (no token, no purpose); only policy-data and call are purposes.
const MANIFEST = http('GET', '/.well-known/mcp-manifest', SERVICE_RID);
const POLICY_DATA = http('POST', '/.well-known/mcp-policy-data', SERVICE_RID);
const purposeCase = async (name, description, claims, request, reason, verifierOverrides) => add(name, description, {
  token: await sign(claims, 'test-gateway-jwt-a'), request, verifierOverrides, valid: reason === undefined, reason });
await add('valid-manifest-without-token', 'GET /.well-known/mcp-manifest without an Authorization header: 200. The manifest is served without authentication; a server must not require a token and the gateway sends none.', {
  token: null, request: MANIFEST, valid: true });
await purposeCase('purpose-call-token-at-policy-data', 'A call token presented to POST /.well-known/mcp-policy-data: a token that can call a tool cannot replace policy data.',
  serviceClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000202' }), POLICY_DATA, 'wrong_purpose');
await purposeCase('purpose-manifest-use-is-unknown', 'use manifest no longer exists (the manifest is open): a token carrying it is invalid_claims, whatever endpoint it is presented to.',
  serviceClaims({ use: 'manifest', jti: '0192d1b2-7c3a-7f00-9a11-000000000203' }), POLICY_DATA, 'invalid_claims');
await purposeCase('purpose-policy-data-token-at-tools-list', 'A policy-data token presented to tools/list.',
  serviceClaims({ use: 'policy-data', jti: '0192d1b2-7c3a-7f00-9a11-000000000207' }), rpc('tools/list'), 'wrong_purpose');
await purposeCase('purpose-policy-data-token-at-tools-call', 'A policy-data token presented to tools/call: the purpose is checked before anything about the variant, so this is wrong_purpose, not service_token_not_allowed.',
  serviceClaims({ use: 'policy-data', jti: '0192d1b2-7c3a-7f00-9a11-000000000208' }), toolsCall('get_issue', SERVICE_RID), 'wrong_purpose');
await purposeCase('purpose-unknown-value', 'use outside call and policy-data.',
  serviceClaims({ use: 'admin', jti: '0192d1b2-7c3a-7f00-9a11-000000000212' }), rpc('tools/list'), 'invalid_claims');
{
  const claims = userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000213' });
  delete claims.use;
  await purposeCase('purpose-missing', 'A token without use (a token of a gateway before 7.0.0 final) is refused; the purpose is required.', claims, toolsCall('get_issue'), 'invalid_claims');
}
await purposeCase('purpose-policy-data-replayed-jti', 'A policy-data token whose jti was already accepted: the one-time jti holds for every purpose.',
  serviceClaims({ use: 'policy-data', jti: '0192d1b2-7c3a-7f00-9a11-000000000214' }), POLICY_DATA, 'replayed_jti', { seenJtis: ['0192d1b2-7c3a-7f00-9a11-000000000214'] });
await purposeCase('purpose-policy-data-with-tool', 'A policy-data token with a tool claim matches no variant.',
  serviceClaims({ use: 'policy-data', tool: 'get_issue', jti: '0192d1b2-7c3a-7f00-9a11-000000000216' }), POLICY_DATA, 'invalid_claims');
await purposeCase('purpose-policy-data-wrong-audience', 'A policy-data token minted for another server.',
  serviceClaims({ use: 'policy-data', aud: 'mcp-confluence', jti: '0192d1b2-7c3a-7f00-9a11-000000000217' }), POLICY_DATA, 'wrong_audience');

await add('service-variant-with-tool', 'Claims of the service variant plus a tool claim; matches neither variant.', {
  token: await sign(serviceClaims({ tool: 'get_issue', jti: '0192d1b2-7c3a-7f00-9a11-000000000034' }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('tool-mismatch', 'JWT issued for get_issue, tools/call asks for delete_issue.', {
  token: await sign(userClaims({ jti: '0192d1b2-7c3a-7f00-9a11-000000000035' }), 'test-gateway-jwt-a'),
  request: toolsCall('delete_issue'), valid: false, reason: 'tool_mismatch' });
await add('idp-token-passthrough', 'User token from the IdP (C1) sent straight to a server; servers accept only gateway tokens.', {
  token: await sign({
    iss: 'https://keycloak.internal/realms/corp', aud: ['mcp-gateway'], sub: '6f1c2a9e-4d4b-4c51-9a53-1e0f0c7d2b11',
    azp: 'claude-code', preferred_username: 'jkowalski', groups: ['mcp-jira-read'], iat: T0, exp: T0 + 1800,
  }, 'test-idp-corp'),
  request: toolsCall('get_issue'), valid: false, reason: 'unknown_kid' });


// ---------- new: resource, pty and act (CC-260) ----------
fresh = true;
const TICKET_URI = 'servicedesk://ticket/SD-1042';
const AGENT_SUB = '3b0f6c52-8f3e-4f0e-b6a2-5d5a1f0e9c11';
const userWithoutTool = (overrides = {}) => {
  const claims = userClaims(overrides);
  delete claims.tool;
  return claims;
};
const jtiOf = (n) => `0192d1b2-7c3a-7f00-9a11-000000000${n}`;
const serviceDeskAudience = { aud: 'mcp-servicedesk' };
const serviceDeskVerifier = { audience: 'mcp-servicedesk' };

await add('valid-resource-read', 'resources/read: the user variant carries resource equal to params.uri and no tool (CC-260).', {
  token: await sign(userWithoutTool({ ...serviceDeskAudience, resource: TICKET_URI, jti: jtiOf(301) }), 'test-gateway-jwt-a'),
  request: resourcesRead(TICKET_URI), verifierOverrides: serviceDeskVerifier, valid: true });
await add('valid-list-resources-user', 'resources/list in a session: the user variant without tool and without resource.', {
  token: await sign(userWithoutTool({ ...serviceDeskAudience, jti: jtiOf(302) }), 'test-gateway-jwt-a'),
  request: rpc('resources/list', USER_RID), verifierOverrides: serviceDeskVerifier, valid: true });
await add('valid-list-resources-service', 'resources/templates/list without a session: the service variant is accepted for the resource lists like for tools/list.', {
  token: await sign(serviceClaims({ ...serviceDeskAudience, jti: jtiOf(303) }), 'test-gateway-jwt-a'),
  request: rpc('resources/templates/list'), verifierOverrides: serviceDeskVerifier, valid: true });
await add('valid-agent-pty', 'An autonomous agent: pty agent, sub of the service account, usr its preferred_username, azp the client agent-<slug>, no mfa and no act (CC-260).', {
  token: await sign(userClaims({ sub: AGENT_SUB, usr: 'service-account-agent-triage', azp: 'agent-triage', pty: 'agent', grp: ['mcp-jira-read'], jti: jtiOf(304) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: true });
await add('valid-delegated-pty-act', 'A delegated call: pty delegated with act {sub, azp} of the agent (defined in 8.0.0, not emitted by the gateway before stage T2). azp is the agent client, equal to act.azp: the receiver checks it against allowedAgentClients, and the rule that ties azp to act.azp belongs to stage T2.', {
  token: await sign(userClaims({ pty: 'delegated', azp: 'agent-triage', act: { sub: AGENT_SUB, azp: 'agent-triage' }, jti: jtiOf(305) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: true });
await add('valid-broker-resolve-resource', 'Broker resolve that serves resources/read: exactly one of tool and resource, here resource.', {
  token: await sign(userWithoutTool({ aud: 'mcp-credential-broker', resource: TICKET_URI, jti: jtiOf(306) }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });

await add('resource-with-tool', 'tool and resource together: at most one of them (CC-260); rejected as invalid_claims.', {
  token: await sign(userClaims({ ...serviceDeskAudience, resource: TICKET_URI, jti: jtiOf(311) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: serviceDeskVerifier, valid: false, reason: 'invalid_claims' });
await add('resource-at-tools-call', 'A token with resource and without tool presented to tools/call: resource belongs to resources/read only.', {
  token: await sign(userWithoutTool({ ...serviceDeskAudience, resource: TICKET_URI, jti: jtiOf(312) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), verifierOverrides: serviceDeskVerifier, valid: false, reason: 'resource_not_allowed' });
await add('resource-missing-at-resources-read', 'resources/read with a token that has no resource claim.', {
  token: await sign(userWithoutTool({ ...serviceDeskAudience, jti: jtiOf(313) }), 'test-gateway-jwt-a'),
  request: resourcesRead(TICKET_URI), verifierOverrides: serviceDeskVerifier, valid: false, reason: 'resource_missing' });
await add('resource-differs-from-uri', 'The token was minted for one URI and params.uri is another: a server does not accept a token issued for another URI.', {
  token: await sign(userWithoutTool({ ...serviceDeskAudience, resource: 'servicedesk://ticket/SD-1043', jti: jtiOf(314) }), 'test-gateway-jwt-a'),
  request: resourcesRead(TICKET_URI), verifierOverrides: serviceDeskVerifier, valid: false, reason: 'resource_mismatch' });
await add('resource-uri-too-long', 'resource longer than 2100 characters (ResourceUri).', {
  token: await sign(userWithoutTool({ ...serviceDeskAudience, resource: `servicedesk://ticket/${'A'.repeat(2090)}`, jti: jtiOf(315) }), 'test-gateway-jwt-a'),
  request: resourcesRead(`servicedesk://ticket/${'A'.repeat(2090)}`), verifierOverrides: serviceDeskVerifier, valid: false, reason: 'invalid_claims' });
await add('service-variant-with-resource', 'The service variant is closed: a resource claim matches neither variant.', {
  token: await sign(serviceClaims({ ...serviceDeskAudience, resource: TICKET_URI, jti: jtiOf(316) }), 'test-gateway-jwt-a'),
  request: resourcesRead(TICKET_URI, SERVICE_RID), verifierOverrides: serviceDeskVerifier, valid: false, reason: 'invalid_claims' });
await add('pty-user', 'pty user is not a value: a human is the absence of the claim (CC-260).', {
  token: await sign(userClaims({ pty: 'user', jti: jtiOf(317) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('pty-agent-with-act', 'pty agent with act: act belongs to delegated only.', {
  token: await sign(userClaims({ pty: 'agent', act: { sub: AGENT_SUB, azp: 'agent-triage' }, jti: jtiOf(318) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('pty-delegated-without-act', 'pty delegated needs act.', {
  token: await sign(userClaims({ pty: 'delegated', jti: jtiOf(319) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('act-extra-field', 'act has exactly sub and azp.', {
  token: await sign(userClaims({ pty: 'delegated', act: { sub: AGENT_SUB, azp: 'agent-triage', mfa: 10 }, jti: jtiOf(320) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('act-without-pty', 'act without pty.', {
  token: await sign(userClaims({ act: { sub: AGENT_SUB, azp: 'agent-triage' }, jti: jtiOf(321) }), 'test-gateway-jwt-a'),
  request: toolsCall('get_issue'), valid: false, reason: 'invalid_claims' });
await add('broker-resolve-agent-valid', 'An autonomous agent token at broker resolve: a valid user-variant token with pty agent and a tool; whether the credential type is allowed for an agent is decided by the broker (broker-eligibility/, CC-261).', {
  token: await sign(userClaims({ sub: AGENT_SUB, usr: 'service-account-agent-triage', azp: 'agent-triage', pty: 'agent', grp: ['mcp-jira-read'], aud: 'mcp-credential-broker', jti: jtiOf(322) }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
await add('broker-resolve-agent-resource', 'An agent token at broker resolve for resources/read: pty agent with resource instead of tool.', {
  token: await sign(userWithoutTool({ sub: AGENT_SUB, usr: 'service-account-agent-triage', azp: 'agent-triage', pty: 'agent', grp: ['mcp-jira-read'], aud: 'mcp-credential-broker', resource: TICKET_URI, jti: jtiOf(323) }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
await add('broker-resolve-delegated-without-act', 'pty delegated without act at broker resolve: invalid_claims, so the broker answers 401 (CC-261).', {
  token: await sign(userClaims({ pty: 'delegated', aud: 'mcp-credential-broker', jti: jtiOf(324) }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: false, reason: 'invalid_claims' });
// ----- package 3 -----
const WIKI = 'mcp-wiki';
const connectorVerifier = (extra = {}) => ({ audience: WIKI, receiverMode: 'connector', ...extra });
const connectorRpc = (method, extra = {}, xRequestId = USER_RID) => ({ kind: 'jsonrpc', method, xRequestId, pathServerId: WIKI, ...extra });
const connectorHttp = (method, path, xRequestId = SERVICE_RID) => ({ kind: 'http', method, path, xRequestId, pathServerId: WIKI });
const wikiUser = (overrides = {}) => userClaims({ aud: WIKI, ...overrides });
const intermediaryConfig = { issuer: 'https://intermediary.corp.local', jwks: 'keys/test-idp-jwks.json', audience: 'mcp-jira' };
const intermediaryToken = (overrides = {}) => sign({ iss: 'https://intermediary.corp.local', aud: 'mcp-jira', iat: T0, exp: T0 + 300, ...overrides }, 'test-idp-corp');
const HEADER = { header: 'X-Gateway-Token' };
const bareToken = await sign(userClaims({ jti: jtiOf(330) }), 'test-gateway-jwt-a');
await add('custom-header-valid', 'jwtHeader X-Gateway-Token: the server reads the internal JWT only from that header, a bare compact JWS without a scheme.', {
  token: bareToken, request: toolsCall('get_issue'), verifierOverrides: HEADER, valid: true });
await add('custom-header-with-bearer-prefix-malformed', 'A scheme in a header other than Authorization is malformed: there the value is the compact JWS alone.', {
  token: `Bearer ${bareToken}`, request: toolsCall('get_issue'), verifierOverrides: HEADER, valid: false, reason: 'malformed' });
await add('custom-header-twice-malformed', 'Exactly one occurrence of the header: two are malformed.', {
  token: bareToken, request: { ...toolsCall('get_issue'), headerOccurrences: 2 }, verifierOverrides: HEADER, valid: false, reason: 'malformed' });
await add('custom-header-token-only-in-authorization', 'A server set to X-Gateway-Token never takes a token in Authorization for the internal JWT: with the header absent the answer is missing_token.', {
  token: null, request: { ...toolsCall('get_issue'), authorization: `Bearer ${bareToken}` }, verifierOverrides: HEADER, valid: false, reason: 'missing_token' });
await add('valid-intermediary-token', 'The optional token of an intermediary in Authorization: Bearer next to the internal JWT in its own header; both pass.', {
  token: await sign(userClaims({ jti: jtiOf(331) }), 'test-gateway-jwt-a'), request: { ...toolsCall('get_issue'), intermediaryToken: await intermediaryToken() },
  verifierOverrides: { ...HEADER, intermediary: intermediaryConfig }, valid: true });
await add('intermediary-missing', 'The verification of the token of the intermediary is on and Authorization carries none: intermediary_token_missing.', {
  token: await sign(userClaims({ jti: jtiOf(332) }), 'test-gateway-jwt-a'), request: toolsCall('get_issue'),
  verifierOverrides: { ...HEADER, intermediary: intermediaryConfig }, valid: false, reason: 'intermediary_token_missing' });
await add('intermediary-wrong-issuer', 'A token of another issuer.', {
  token: await sign(userClaims({ jti: jtiOf(333) }), 'test-gateway-jwt-a'), request: { ...toolsCall('get_issue'), intermediaryToken: await intermediaryToken({ iss: 'https://elsewhere.corp.local' }) },
  verifierOverrides: { ...HEADER, intermediary: intermediaryConfig }, valid: false, reason: 'intermediary_token_invalid' });
await add('intermediary-wrong-audience', 'A token whose audience does not contain the configured one.', {
  token: await sign(userClaims({ jti: jtiOf(334) }), 'test-gateway-jwt-a'), request: { ...toolsCall('get_issue'), intermediaryToken: await intermediaryToken({ aud: 'another-api' }) },
  verifierOverrides: { ...HEADER, intermediary: intermediaryConfig }, valid: false, reason: 'intermediary_token_invalid' });
await add('intermediary-expired', 'An expired token (the tolerance is 30 s).', {
  token: await sign(userClaims({ jti: jtiOf(335) }), 'test-gateway-jwt-a'), request: { ...toolsCall('get_issue'), intermediaryToken: await intermediaryToken({ iat: T0 - 600, exp: T0 - 300 }) },
  verifierOverrides: { ...HEADER, intermediary: intermediaryConfig }, valid: false, reason: 'intermediary_token_invalid' });
await add('intermediary-and-wrong-purpose', 'The internal JWT is checked first: a token of the wrong purpose stays wrong_purpose whatever the token of the intermediary says.', {
  token: await sign(serviceClaims({ use: 'policy-data', jti: jtiOf(336) }), 'test-gateway-jwt-a'), request: { ...rpc('tools/list'), intermediaryToken: await intermediaryToken({ aud: 'another-api' }) },
  verifierOverrides: { ...HEADER, intermediary: intermediaryConfig }, valid: false, reason: 'wrong_purpose' });
await add('valid-connector-config-push', 'The push of the configuration to the connector: the service variant, use connector-config, aud equal to the server of the path.', {
  token: await sign(serviceClaims({ aud: WIKI, use: 'connector-config', prv: 1795771800000, jti: jtiOf(337) }), 'test-gateway-jwt-a'),
  request: connectorHttp('POST', `/s/${WIKI}/.well-known/mcp-connector-config`), verifierOverrides: connectorVerifier(), valid: true });
await add('valid-connector-config-delete', 'DELETE of the configuration with the same token rules.', {
  token: await sign(serviceClaims({ aud: WIKI, use: 'connector-config', prv: 1795771800000, jti: jtiOf(338) }), 'test-gateway-jwt-a'),
  request: connectorHttp('DELETE', `/s/${WIKI}/.well-known/mcp-connector-config`), verifierOverrides: connectorVerifier(), valid: true });
await add('purpose-connector-config-at-mcp', 'A connector-config token at the MCP endpoint of the connector: wrong_purpose.', {
  token: await sign(serviceClaims({ aud: WIKI, use: 'connector-config', jti: jtiOf(339) }), 'test-gateway-jwt-a'),
  request: connectorRpc('tools/list', {}, SERVICE_RID), verifierOverrides: connectorVerifier(), valid: false, reason: 'wrong_purpose' });
await add('purpose-call-at-connector-config', 'A call token at the path of the configuration: wrong_purpose.', {
  token: await sign(serviceClaims({ aud: WIKI, jti: jtiOf(340) }), 'test-gateway-jwt-a'),
  request: connectorHttp('POST', `/s/${WIKI}/.well-known/mcp-connector-config`), verifierOverrides: connectorVerifier(), valid: false, reason: 'wrong_purpose' });
await add('purpose-policy-data-at-connector-config', 'A policy-data token at the path of the configuration: wrong_purpose.', {
  token: await sign(serviceClaims({ aud: WIKI, use: 'policy-data', jti: jtiOf(341) }), 'test-gateway-jwt-a'),
  request: connectorHttp('POST', `/s/${WIKI}/.well-known/mcp-connector-config`), verifierOverrides: connectorVerifier(), valid: false, reason: 'wrong_purpose' });
await add('purpose-connector-config-user-variant', 'The user variant has use call only: use connector-config with a user is invalid_claims.', {
  token: await sign(wikiUser({ use: 'connector-config', jti: jtiOf(342) }), 'test-gateway-jwt-a'),
  request: connectorHttp('POST', `/s/${WIKI}/.well-known/mcp-connector-config`, USER_RID), verifierOverrides: connectorVerifier(), valid: false, reason: 'invalid_claims' });
await add('connector-config-at-native-server', 'A native server 9.0.0 refuses the purpose everywhere: connector-config at its MCP endpoint is wrong_purpose.', {
  token: await sign(serviceClaims({ use: 'connector-config', jti: jtiOf(343) }), 'test-gateway-jwt-a'),
  request: rpc('tools/list'), verifierOverrides: { receiverMode: 'native' }, valid: false, reason: 'wrong_purpose' });
await add('connector-aud-equals-path', 'A tools/call at the connector: aud is the server of the path.', {
  token: await sign(wikiUser({ tool: 'search_pages', jti: jtiOf(344) }), 'test-gateway-jwt-a'),
  request: connectorRpc('tools/call', { toolName: 'search_pages' }), verifierOverrides: connectorVerifier(), valid: true });
await add('connector-aud-differs-from-path', 'A token minted for mcp-wiki is useless under /s/mcp-docs/: wrong_audience.', {
  token: await sign(wikiUser({ tool: 'search_pages', jti: jtiOf(345) }), 'test-gateway-jwt-a'),
  request: { ...connectorRpc('tools/call', { toolName: 'search_pages' }), pathServerId: 'mcp-docs' }, verifierOverrides: connectorVerifier(), valid: false, reason: 'wrong_audience' });
await add('connector-jti-shared-across-servers', 'jti is one-time within the process for every server: a jti seen under another server is replayed_jti.', {
  token: await sign(wikiUser({ tool: 'search_pages', jti: jtiOf(346) }), 'test-gateway-jwt-a'),
  request: connectorRpc('tools/call', { toolName: 'search_pages' }), verifierOverrides: connectorVerifier({ seenJtis: [jtiOf(346)] }), valid: false, reason: 'replayed_jti' });
await add('valid-connector-manifest-without-token', 'The manifest of every server under /s/<serverId>/ is open, like the one at the origin.', {
  token: null, request: connectorHttp('GET', `/s/${WIKI}/.well-known/mcp-manifest`), verifierOverrides: connectorVerifier(), valid: true });
await add('valid-prompt-get-connector', 'prompts/get at the connector: the claim prompt equals params.name, no tool.', {
  token: await sign(wikiUser({ tool: undefined, prompt: 'summarize_page', jti: jtiOf(347) }), 'test-gateway-jwt-a'),
  request: connectorRpc('prompts/get', { promptName: 'summarize_page' }), verifierOverrides: connectorVerifier(), valid: true });
await add('prompt-with-tool', 'At most one of tool, resource and prompt: prompt next to tool is invalid_claims.', {
  token: await sign(wikiUser({ prompt: 'summarize_page', jti: jtiOf(348) }), 'test-gateway-jwt-a'),
  request: connectorRpc('prompts/get', { promptName: 'summarize_page' }), verifierOverrides: connectorVerifier(), valid: false, reason: 'invalid_claims' });
await add('prompt-at-native-server', 'A native server never serves prompts/get, so a token with prompt is invalid_claims there.', {
  token: await sign(userWithoutTool({ prompt: 'summarize_page', jti: jtiOf(349) }), 'test-gateway-jwt-a'),
  request: rpc('prompts/get', USER_RID), verifierOverrides: { receiverMode: 'native' }, valid: false, reason: 'invalid_claims' });
await add('prompt-differs-from-name', 'The token was minted for another prompt than params.name: prompt_mismatch.', {
  token: await sign(userWithoutTool({ aud: WIKI, prompt: 'summarize_page', jti: jtiOf(350) }), 'test-gateway-jwt-a'),
  request: connectorRpc('prompts/get', { promptName: 'other_prompt' }), verifierOverrides: connectorVerifier(), valid: false, reason: 'prompt_mismatch' });
await add('prompt-missing-at-prompts-get', 'prompts/get at the connector without the claim: prompt_missing.', {
  token: await sign(userWithoutTool({ aud: WIKI, jti: jtiOf(351) }), 'test-gateway-jwt-a'),
  request: connectorRpc('prompts/get', { promptName: 'summarize_page' }), verifierOverrides: connectorVerifier(), valid: false, reason: 'prompt_missing' });
await add('prompt-at-tools-call', 'The claim prompt on a request that is not prompts/get: prompt_not_allowed.', {
  token: await sign(userWithoutTool({ aud: WIKI, prompt: 'summarize_page', jti: jtiOf(352) }), 'test-gateway-jwt-a'),
  request: connectorRpc('tools/call', { toolName: 'search_pages' }), verifierOverrides: connectorVerifier(), valid: false, reason: 'prompt_not_allowed' });
await add('valid-broker-resolve-prompt', 'Broker resolve that serves prompts/get of a foreign server: exactly one of tool, resource and prompt, here prompt.', {
  token: await sign(userWithoutTool({ aud: 'mcp-credential-broker', prompt: 'summarize_page', jti: jtiOf(353) }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: true });
await add('broker-resolve-tool-and-prompt', 'tool and prompt together at resolve: invalid_claims.', {
  token: await sign(userClaims({ aud: 'mcp-credential-broker', prompt: 'summarize_page', jti: jtiOf(354) }), 'test-gateway-jwt-a'),
  request: http('POST', '/v1/credentials/resolve'), verifierOverrides: { audience: 'mcp-credential-broker' }, valid: false, reason: 'invalid_claims' });
await add('valid-adapter-classification-update', 'tools/call of a foreign tool classified UPDATE: mcp_risk UPDATE with mcp_action update, as the connector expects.', {
  token: await sign(wikiUser({ tool: 'create_page', mcp_risk: 'UPDATE', mcp_action: 'update', jti: jtiOf(355) }), 'test-gateway-jwt-a'),
  request: connectorRpc('tools/call', { toolName: 'create_page' }), verifierOverrides: connectorVerifier(), valid: true });
fresh = false;

mkdirSync(path('test-vectors', 'jwt'), { recursive: true });
const onlyNew = process.argv.includes('--only-new');
const written = vectors.filter((v) => !onlyNew || v.fresh);
for (const v of written) {
  const { header, claims } = decode(v.token);
  const body = {
    description: v.description,
    token: v.token,
    header,
    claims,
    verifier: v.verifier,
    request: v.request,
    expected: v.valid ? { valid: true, httpStatus: 200 } : { valid: false, httpStatus: 401, reason: v.reason },
  };
  writeFileSync(path('test-vectors', 'jwt', `${v.name}.json`), JSON.stringify(body, null, 2) + '\n');
}
console.log(`wrote ${written.length} JWT vectors`);
