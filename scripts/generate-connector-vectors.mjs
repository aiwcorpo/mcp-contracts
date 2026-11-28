// Generates the vectors of the connection options of a server (well-known location, jwtHeader, intermediary): server-links, header-name,
// bound-secret and intermediary-token, and the vectors that they add to server-connection. The expected values come from scripts/lib; the gateway
// and the starter must reproduce them. It only adds files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { path } from './lib/contracts.mjs';
import { wellKnownUrl, requestHeaders } from './lib/server-links.mjs';
import { headerNameDecision } from './lib/header-name.mjs';
import { boundSecretDecision } from './lib/bound-secret.mjs';
import { cacheDecision, fetchGate, fetchPlan, on401, tokenResponseDecision } from './lib/intermediary-token.mjs';
import { connectionOptionsView, createServerDecision } from './lib/server-connection.mjs';

const writer = (dir) => {
  mkdirSync(path('test-vectors', dir), { recursive: true });
  return (name, value) => writeFileSync(path('test-vectors', dir, `${name}.json`), JSON.stringify(value, null, 2) + '\n');
};
const SHA = (c) => `sha256:${c.repeat(64)}`;

// ---------- server-links ----------
{
  const out = writer('server-links');
  const link = (name, description, input) => out(name, { description, kind: 'well-known', input, expected: wellKnownUrl(input.internalUrl, input.location, input.name) });
  link('origin-default', 'The default location is the origin of internalUrl, as before: the well-known paths are not under the path.', { internalUrl: 'https://mcp-jira.corp.local:8443/mcp/jira', location: 'origin', name: 'mcp-manifest' });
  link('path-two-segments', 'With path the document is next to the MCP endpoint: /s/mcp-jira/mcp gives the base /s/mcp-jira.', { internalUrl: 'https://connector.platform.local:8443/s/mcp-jira/mcp', location: 'path', name: 'mcp-manifest' });
  link('path-policy-data', 'The same base for the policy data.', { internalUrl: 'https://gateway.corp.local/jira/mcp', location: 'path', name: 'mcp-policy-data' });
  link('path-deep', 'A deeper path keeps all segments but the last.', { internalUrl: 'https://gateway.corp.local/a/b/c/mcp', location: 'path', name: 'mcp-manifest' });
  link('path-one-segment-refused', 'One segment is a refusal, not a silent return to the origin: at the origin lies the manifest of a server exposed at the root, or none.', { internalUrl: 'https://gateway.corp.local/mcp', location: 'path', name: 'mcp-manifest' });
  link('path-root-only', 'No path at all.', { internalUrl: 'https://gateway.corp.local/', location: 'path', name: 'mcp-manifest' });
  link('path-trailing-slash', 'A trailing slash is refused.', { internalUrl: 'https://gateway.corp.local/jira/mcp/', location: 'path', name: 'mcp-manifest' });
  link('path-dot-segment', 'A dot segment is refused.', { internalUrl: 'https://gateway.corp.local/jira/./mcp', location: 'path', name: 'mcp-manifest' });
  link('path-dotdot-segment', 'A dot-dot segment is refused (the URL parser would resolve it, so the rule looks at the text).', { internalUrl: 'https://gateway.corp.local/jira/%2e%2e/mcp', location: 'path', name: 'mcp-manifest' });
  link('path-percent-encoded', 'Percent encoding is refused.', { internalUrl: 'https://gateway.corp.local/ji%72a/mcp', location: 'path', name: 'mcp-manifest' });
  link('path-query', 'A query is refused.', { internalUrl: 'https://gateway.corp.local/jira/mcp?x=1', location: 'path', name: 'mcp-manifest' });
  const headers = (name, description, input) => out(name, { description, kind: 'headers', input, expected: requestHeaders(input) });
  headers('headers-default', 'No option: the internal JWT in Authorization: Bearer, as before.', { request: 'mcp' });
  headers('headers-custom-jwt-header', 'jwtHeader X-Gateway-Token: the bare compact JWS in that header, nothing in Authorization.', { request: 'mcp', jwtHeader: 'X-Gateway-Token' });
  headers('headers-intermediary', 'With an intermediary the token of the intermediary is Authorization: Bearer and the internal JWT is in its own header; the internal JWT never goes to Authorization.', { request: 'mcp', jwtHeader: 'X-Gateway-Token', intermediary: true });
  headers('headers-policy-data-with-intermediary', 'The push of policy data carries both tokens as well.', { request: 'policy-data', jwtHeader: 'X-Gateway-Token', intermediary: true });
  headers('headers-manifest-with-intermediary', 'The manifest carries no internal JWT, but behind an intermediary the token of the intermediary may arrive in Authorization.', { request: 'manifest', jwtHeader: 'X-Gateway-Token', intermediary: true });
  headers('headers-manifest-default', 'The manifest without options carries nothing.', { request: 'manifest' });
  headers('headers-jwt-header-authorization-lowercase', 'jwtHeader authorization is Authorization: the internal JWT goes there as Bearer and the token of the intermediary is not sent in the same header.', { request: 'mcp', jwtHeader: 'authorization', intermediary: true });
  headers('headers-intermediary-before-approval-pinned-withheld', 'Before the approval of the connection, with a certificate that does not validate as ca (a pinned proposal), the token of the intermediary is not sent.', { request: 'manifest', jwtHeader: 'X-Gateway-Token', intermediary: true, connection: { approved: false, validatesAsCa: false } });
  headers('headers-intermediary-before-approval-ca-sent', 'Before the approval, a certificate that passes the ca validation (chain and host name) gets the token.', { request: 'manifest', jwtHeader: 'X-Gateway-Token', intermediary: true, connection: { approved: false, validatesAsCa: true } });
  headers('headers-intermediary-plain-http-withheld', 'Never over http, even for an approved connection.', { request: 'mcp', jwtHeader: 'X-Gateway-Token', intermediary: true, scheme: 'http', connection: { approved: true, validatesAsCa: false } });
}

// ---------- header-name ----------
{
  const out = writer('header-name');
  const name = (file, description, input) => out(file, { description, input, expected: headerNameDecision(input.name, input.use) });
  name('jwt-header-x-valid', 'An X- name that is not reserved.', { name: 'X-Gateway-Token', use: 'jwt-header' });
  name('jwt-header-authorization-default', 'Authorization is the default and is allowed.', { name: 'Authorization', use: 'jwt-header' });
  name('jwt-header-not-x-prefixed', 'jwtHeader is Authorization or an X- name.', { name: 'Gateway-Token', use: 'jwt-header' });
  name('jwt-header-expect', 'The JDK client rejects Expect with an exception.', { name: 'Expect', use: 'jwt-header' });
  name('jwt-header-user-agent', 'An intermediary logs User-Agent: a JWT would reach an access log.', { name: 'User-Agent', use: 'jwt-header' });
  name('jwt-header-x-mcp-credential', 'The prefix X-MCP- is reserved.', { name: 'X-MCP-Credential', use: 'jwt-header' });
  name('jwt-header-x-forwarded-for', 'The prefix X-Forwarded- is reserved.', { name: 'X-Forwarded-For', use: 'jwt-header' });
  name('jwt-header-x-original-url', 'The prefix X-Original- is reserved.', { name: 'X-Original-URL', use: 'jwt-header' });
  name('jwt-header-mcp-session-id', 'A header of the MCP protocol.', { name: 'Mcp-Session-Id', use: 'jwt-header' });
  name('jwt-header-cookie', 'Cookie is reserved.', { name: 'Cookie', use: 'jwt-header' });
  name('jwt-header-host', 'Host is rejected by the JDK client.', { name: 'Host', use: 'jwt-header' });
  name('jwt-header-case-insensitive-reserved', 'Names compare without regard to case.', { name: 'x-MCP-gateway-token', use: 'jwt-header' });
  name('jwt-header-syntax', 'A name with a character outside letters, digits and hyphens.', { name: 'X-Gateway_Token', use: 'jwt-header' });
  name('jwt-header-too-long', 'A name of 65 characters.', { name: `X-${'a'.repeat(63)}`, use: 'jwt-header' });
}

// ---------- bound-secret ----------
{
  const out = writer('bound-secret');
  const intermediaryFile = { kind: 'intermediary', tokenUrl: 'https://idp.proxy.corp.local/oauth/token', clientId: 'platform-gateway', clientSecret: 'test-client-secret-0001', origins: ['https://gateway.corp.local'], scope: 'mcp', audience: 'mcp-servers' };
  const request = { internalUrl: 'https://gateway.corp.local/jira/mcp', allowPlainHttp: false, jwtHeader: 'X-Gateway-Token' };
  const decision = (name, description, input) => out(name, { description, input, expected: boundSecretDecision(input) });
  decision('intermediary-valid', 'The file is of the right kind, the origin of internalUrl is listed, https, a jwtHeader other than Authorization.', { kind: 'intermediary', file: intermediaryFile, request });
  decision('intermediary-missing', 'No file of that name.', { kind: 'intermediary', file: null, request });
  decision('intermediary-wrong-kind-refused', 'A file of the operator of another kind is never used for the intermediary: a reference to another secret is a refusal, not the sending of it.', { kind: 'intermediary', file: { kind: 'discovery', foreignUrl: 'https://wiki.corp.local/mcp', headerName: 'Api-Key', headerValue: 'test-header-value-0001' }, request });
  decision('intermediary-raw-secret-file-refused', 'A file without a kind (a plain secret of the operator) is invalid.', { kind: 'intermediary', file: { clientSecret: 'test-client-secret-0001' }, request });
  decision('intermediary-extra-field-refused', 'The object is closed.', { kind: 'intermediary', file: { ...intermediaryFile, note: 'x' }, request });
  decision('intermediary-origin-not-listed-unbound', 'The origin of internalUrl is not among the origins of the file.', { kind: 'intermediary', file: intermediaryFile, request: { ...request, internalUrl: 'https://other.corp.local/jira/mcp' } });
  decision('intermediary-plain-http-refused', 'allowPlainHttp true: the token would go in clear text.', { kind: 'intermediary', file: intermediaryFile, request: { ...request, allowPlainHttp: true } });
  decision('intermediary-jwt-header-authorization-conflict', 'The internal JWT and the token of the intermediary cannot share Authorization.', { kind: 'intermediary', file: intermediaryFile, request: { ...request, jwtHeader: 'Authorization' } });
  decision('intermediary-jwt-header-authorization-lowercase-conflict', 'Header names compare without regard to case (R2): authorization is Authorization.', { kind: 'intermediary', file: intermediaryFile, request: { ...request, jwtHeader: 'authorization' } });
  decision('intermediary-origin-default-port-listed', 'https://h:443 in the file is the origin https://h: the default port does not make a different origin.', { kind: 'intermediary', file: { ...intermediaryFile, origins: ['https://gateway.corp.local:443'] }, request });
}

// ---------- intermediary-token ----------
{
  const out = writer('intermediary-token');
  const response = (name, description, input) => out(name, { description, kind: 'response', input, expected: tokenResponseDecision(input) });
  const ok = { status: 200, bodyBytes: 120, body: { access_token: 'test-access-token-0001', token_type: 'Bearer', expires_in: 300 } };
  response('response-accepted', 'A 200 with a token, Bearer and expires_in.', ok);
  response('token-type-lowercase-bearer-accepted', 'token_type compares without regard to case.', { ...ok, body: { ...ok.body, token_type: 'bearer' } });
  response('token-type-mac-rejected', 'Only Bearer.', { ...ok, body: { ...ok.body, token_type: 'mac' } });
  response('expires-in-absent-is-60', 'No expires_in means 60.', { ...ok, body: { access_token: ok.body.access_token, token_type: 'Bearer' } });
  response('expires-in-zero-rejected', 'expires_in 0.', { ...ok, body: { ...ok.body, expires_in: 0 } });
  response('expires-in-over-a-day-rejected', 'expires_in over 86400.', { ...ok, body: { ...ok.body, expires_in: 86401 } });
  response('expires-in-not-an-integer-rejected', 'expires_in 1.5.', { ...ok, body: { ...ok.body, expires_in: 1.5 } });
  response('access-token-with-space-rejected', 'access_token has characters outside [!-~].', { ...ok, body: { ...ok.body, access_token: 'a b' } });
  response('access-token-too-long-rejected', 'access_token over 8192 characters.', { ...ok, body: { ...ok.body, access_token: 'a'.repeat(8193) } });
  response('response-over-64-kib-refused', 'A body over 64 KiB.', { ...ok, bodyBytes: 65537 });
  response('redirect-refused', 'No redirects: the credentials of the client would go to another address.', { status: 302, redirect: true, bodyBytes: 0, body: null });
  response('status-401-rejected', 'Any status other than 200.', { status: 401, bodyBytes: 20, body: { error: 'invalid_client' } });
  const cache = (name, description, input) => out(name, { description, kind: 'cache', input, expected: cacheDecision(input) });
  cache('refresh-30-seconds-before-expiry', 'The token is used until 30 s before it expires: 300 s gives 270 s.', { expiresIn: 300, ageSeconds: 269 });
  cache('refresh-after-the-term', 'At 270 s it is fetched again.', { expiresIn: 300, ageSeconds: 270 });
  cache('expires-in-capped-3600', 'A day-long token is cached for 3570 s.', { expiresIn: 86400, ageSeconds: 3569 });
  cache('expires-in-capped-3600-expired', 'And not longer.', { expiresIn: 86400, ageSeconds: 3570 });
  cache('short-token-cached-10-seconds-at-least', 'A token of 20 s is still cached for 10 s, so the identity provider is not asked on every call.', { expiresIn: 20, ageSeconds: 9 });
  const plan = (name, description, input) => out(name, { description, kind: 'plan', input, expected: fetchPlan(input) });
  plan('cache-hit', 'A usable token is used.', { cached: { expiresIn: 300, ageSeconds: 10 } });
  plan('refresh-single-flight', 'Parallel requests wait for one fetch.', { cached: null, inFlight: true });
  plan('failure-backoff-10s', 'After a failed fetch the next one is at the earliest 10 s later; the requests meanwhile end as for a missing token.', { cached: null, secondsSinceFailure: 4 });
  plan('failure-backoff-over', 'After 10 s a fetch is allowed.', { cached: null, secondsSinceFailure: 10 });
  plan('first-fetch', 'Nothing cached, nothing in flight.', {});
  const on = (name, description, body) => out(name, { description, kind: 'on401', input: { body }, expected: on401({ body }) });
  on('server-c2-401-keeps-cache', 'A 401 that is a refusal of C2 of the server (here a replay) does not clear the cache.', { error: 'unauthenticated', reason: 'replayed_jti' });
  on('server-c2-401-wrong-jwt-header-keeps-cache', 'A wrong jwtHeader gives missing_token: the cache stays, so a mistake does not cost a fetch per call.', { error: 'unauthenticated', reason: 'missing_token' });
  on('intermediary-401-clears-cache', 'The server says the token of the intermediary is invalid.', { error: 'unauthenticated', reason: 'intermediary_token_invalid' });
  on('intermediary-401-missing-clears-cache', 'The server says the token of the intermediary is missing.', { error: 'unauthenticated', reason: 'intermediary_token_missing' });
  on('non-c2-401-clears-cache', 'A 401 of the intermediary itself (no reason of C2 in the body).', { message: 'Unauthorized' });
  on('401-without-body-clears-cache', 'No body at all.', null);
  const gate = (name, description, input) => out(name, { description, kind: 'gate', input, expected: fetchGate(input) });
  gate('token-url-address-refused', 'The host of tokenUrl resolves to a link-local address: the address rule refuses it before the fetch.', { fileState: 'valid', resolved: ['169.254.169.254'] });
  gate('secret-file-missing', 'The file vanished: no fetch.', { fileState: 'missing', resolved: [] });
  gate('secret-file-invalid', 'The file no longer matches the schema.', { fileState: 'invalid', resolved: [] });
  gate('secret-file-unbound', 'The origin of the server is not in the file any more.', { fileState: 'unbound', resolved: [] });
  gate('fetch-allowed', 'An allowed address.', { fileState: 'valid', resolved: ['10.20.30.40'] });
}


{
  // server-connection: createServer options, the manifestReason of a failed rule, view fields
  const out = writer('server-connection');
  const entry = (name, description, kind, input, expected) => out(name, { description, kind, input: { [kind]: input }, expected });
  const create = (name, description, input) => entry(name, description, 'createServer', input, createServerDecision(input));
  create('add-well-known-path-pulls-under-path', 'wellKnownLocation path: the manifest is pulled next to the MCP endpoint.', { internalUrl: 'https://gateway.corp.local/jira/mcp', wellKnownLocation: 'path' });
  create('add-well-known-path-invalid', 'A path of one segment is 422 internal_url_path_invalid, before anything is resolved.', { internalUrl: 'https://gateway.corp.local/mcp', wellKnownLocation: 'path' });
  create('add-well-known-origin-default', 'Without the option the manifest is at the origin, as before.', { internalUrl: 'https://gateway.corp.local/mcp' });
  create('add-manifest-reason-prompts-invalid', 'A failed rule of the prompts gets its own manifestReason.', { internalUrl: 'https://mcp-wiki.corp.local/mcp', manifest: { failedRule: 'prompts-valid' } });
  create('add-manifest-reason-resource-templates-invalid', 'A failed rule of the resource templates gets its own manifestReason.', { internalUrl: 'https://mcp-wiki.corp.local/mcp', manifest: { failedRule: 'uri-variables-bound' } });
  create('add-manifest-reason-resources-invalid', 'The rules of static resources.', { internalUrl: 'https://mcp-wiki.corp.local/mcp', manifest: { failedRule: 'resource-uri-scheme' } });
  create('add-manifest-reason-other-rule-has-none', 'A rule that keeps the older reasons has no new manifestReason.', { internalUrl: 'https://mcp-wiki.corp.local/mcp', manifest: { failedRule: 'definition-hash-matches' } });
  const view = (name, description, input) => entry(name, description, 'connectionOptionsView', input, connectionOptionsView(input));
  view('view-origin-field-absent', 'At the default values the new fields are absent, so the view of an existing server is byte for byte the one of 8.0.0 (a BFF of 7.2 validates it as a closed object).', {});
  view('view-path-and-header-present', 'Non-default values are present.', { wellKnownLocation: 'path', jwtHeader: 'X-Gateway-Token', intermediary: { credentialRef: 'gateway-proxy', lastTokenError: null } });
}
console.log('connector vectors written');
