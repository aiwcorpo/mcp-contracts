// Generates the vectors of the 9.0.0 cloud line: hub-systems, hub-connection-values, connection-config-header, confirmation-level,
// implicit-groups, scope-type-grants and foreign-schema-flatten, and the vectors it adds to foreign-catalog and connector-foreign. The expected values come from scripts/lib; the
// broker, the gateway, the connector, the hub and the portal must reproduce them. It only adds files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { path } from './lib/contracts.mjs';
import { connectionConfigHeader, connectionConfigRead, connectionValuesDecision, hubSystemDecision, resolvedConnection } from './lib/hub-connection.mjs';
import { confirmationRequired, installationPolicy, userLevelDecision } from './lib/confirmation-level.mjs';
import { implicitGroups, implicitGroupsConfigDecision } from './lib/implicit-groups.mjs';
import { catalogEntries, flattenForeignSchema } from './lib/foreign-catalog.mjs';
import { appliedScopeTypeGrants, scopeTypeGrantsWriteDecision } from './lib/scope-type-grants.mjs';
import { foreignRequestHeaders } from './lib/connector-foreign.mjs';

const writer = (dir) => {
  mkdirSync(path('test-vectors', dir), { recursive: true });
  return (name, value) => writeFileSync(path('test-vectors', dir, `${name}.json`), JSON.stringify(value, null, 2) + '\n');
};
const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------- hub-systems ----------
{
  const out = writer('hub-systems');
  const system = (name, description, body) => out(name, { description, input: { body }, expected: hubSystemDecision({ body }) });
  const oauthHub = {
    baseUrl: 'https://api.tracker.example.test/v2', adapter: 'hub', supportedTypes: ['user-oauth'], defaultType: 'user-oauth', secretScheme: 'Bearer',
    oauth: { clientId: 'client-0001', authorizeUrl: 'https://auth.tracker.example.test/authorize', tokenUrl: 'https://auth.tracker.example.test/token', scopes: ['read', 'write'] },
    whoami: { path: '/me', usernameField: '/user/email' },
  };
  const perAccount = {
    ...clone(oauthHub),
    baseUrl: 'https://{subdomain}.desk.example.test/api/v2',
    oauth: { clientId: 'client-0001', authorizeUrl: 'https://{subdomain}.desk.example.test/oauth/authorize', tokenUrl: 'https://{subdomain}.desk.example.test/oauth/token', pkce: 'S256', tokenEndpointAuth: 'client_secret_post' },
    connection: { subdomain: { kind: 'host-label', pattern: '^[a-z0-9][a-z0-9-]{0,62}$', description: 'Account subdomain' } },
  };
  system('oauth-plain-ok', 'A hub system with user-oauth, the plain authorization code flow and a whoami.', oauthHub);
  system('oauth-profile-ok', 'The OAuth profile of a provider: comma-separated user_scope, pointers into the token response, an ok flag.', {
    ...clone(oauthHub), oauth: { ...oauthHub.oauth, scopeParam: 'user_scope', scopeSeparator: ',', tokenResponse: { okPointer: '/ok', accessToken: '/authed_user/access_token' }, refresh: 'optional' },
    whoami: { path: '/auth.test', usernameField: '/user', okPointer: '/ok' },
  });
  system('user-secret-only-ok', 'A hub system with a user secret only needs no whoami.', { ...clone(oauthHub), supportedTypes: ['user-secret'], defaultType: 'user-secret', oauth: undefined, whoami: undefined });
  system('service-account-refused', 'The hub takes user credentials only: no service account in the cloud.', { ...clone(oauthHub), supportedTypes: ['service-account'], defaultType: 'service-account', oauth: undefined, whoami: undefined });
  system('token-exchange-refused', 'token-exchange is not a type of the adapter hub.', { ...clone(oauthHub), supportedTypes: ['user-oauth', 'token-exchange'] });
  system('user-oauth-without-whoami-refused', 'With user-oauth nothing else says whose the token is: whoami is required.', { ...clone(oauthHub), whoami: undefined });
  system('public-client-without-pkce-refused', 'A public client (tokenEndpointAuth none) without PKCE.', { ...clone(oauthHub), oauth: { ...oauthHub.oauth, tokenEndpointAuth: 'none', pkce: 'none' } });
  system('extra-authorize-param-not-allowed-refused', 'Only access_type, prompt, owner and audience may be added to the authorize request.', { ...clone(oauthHub), oauth: { ...oauthHub.oauth, extraAuthorizeParams: { redirect_uri: 'x' } } });
  system('token-pointer-invalid-refused', 'A token pointer that is not a JSON pointer.', { ...clone(oauthHub), oauth: { ...oauthHub.oauth, tokenResponse: { accessToken: 'access_token' } } });
  system('header-format-two-credentials-refused', 'headerFormat holds {credential} exactly once.', { ...clone(oauthHub), whoami: { ...oauthHub.whoami, headerFormat: '{credential} {credential}' } });
  system('profile-on-generic-rest-refused', 'The OAuth profile belongs to the adapter hub.', { ...clone(oauthHub), adapter: 'generic-rest', supportedTypes: ['user-secret'], defaultType: 'user-secret', oauth: { clientId: 'c', pkce: 'S256' }, whoami: { path: '/me', usernameField: 'login' } });
  system('connection-on-mcp-foreign-refused', 'Connection parameters belong to the adapter hub, not to a foreign server.', { baseUrl: 'https://wiki.example.test/mcp', adapter: 'mcp-foreign', supportedTypes: ['user-secret'], defaultType: 'user-secret', secretScheme: 'Bearer', connection: perAccount.connection });
  system('host-label-ok', 'A subdomain per account in every address of the system.', perAccount);
  system('placeholder-undeclared-refused', 'Every placeholder of an address is a declared host-label parameter.', { ...clone(perAccount), connection: {} });
  system('host-label-unused-refused', 'A host-label parameter that no address uses.', { ...clone(perAccount), connection: { ...perAccount.connection, region: { kind: 'host-label', pattern: '^[a-z]{2}$' } } });
  system('placeholder-in-path-refused', 'A placeholder stands only for a whole label of the host, never in the path.', { ...clone(perAccount), baseUrl: 'https://desk.example.test/{subdomain}/api' });
  system('placeholder-two-fixed-labels-refused', 'The host keeps at least two fixed labels to the right of a placeholder.', { ...clone(perAccount), baseUrl: 'https://{subdomain}.test/api', oauth: { ...perAccount.oauth, authorizeUrl: 'https://auth.example.test/a', tokenUrl: 'https://auth.example.test/t' } });
  system('placeholder-part-of-label-refused', 'x{subdomain}.example.test is not a whole label.', { ...clone(perAccount), baseUrl: 'https://x{subdomain}.desk.example.test/api' });
  system('pattern-not-anchored-refused', 'The pattern of a parameter is anchored.', { ...clone(perAccount), connection: { subdomain: { kind: 'host-label', pattern: '[a-z]+' } } });
  system('pattern-outside-grammar-refused', 'The pattern of a parameter follows the grammar of resource patterns (no nested quantifier).', { ...clone(perAccount), connection: { subdomain: { kind: 'host-label', pattern: '^([a-z]+)+$' } } });
  system('five-parameters-refused', 'At most 4 parameters.', { ...clone(perAccount), connection: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((n) => [n, { kind: 'origin', pattern: '^[a-z.]+$' }])) });
  system('origin-ok', 'An instance URL per account (origin), forwarded to the hub, not used in the addresses of the broker.', {
    ...clone(oauthHub), connection: { instanceUrl: { kind: 'origin', pattern: '^[a-z0-9-]+\\.my\\.crm\\.example\\.test$' } },
  });
  const clientIdSystem = { ...clone(perAccount), oauth: { authorizeUrl: perAccount.oauth.authorizeUrl, tokenUrl: perAccount.oauth.tokenUrl }, connection: { ...perAccount.connection, clientId: { kind: 'client-id', description: 'Client id of the OAuth app of the account' } } };
  system('client-id-per-account-ok', 'The client id of an OAuth app of the account is a connection parameter; the system has no client of its own.', clientIdSystem);
  system('client-id-with-system-client-refused', 'A client-id parameter and a client id of the system at once.', { ...clone(clientIdSystem), oauth: { ...clientIdSystem.oauth, clientId: 'client-0001' } });
  system('client-id-with-pattern-refused', 'A client-id parameter has no pattern: any visible ASCII.', { ...clone(clientIdSystem), connection: { ...clientIdSystem.connection, clientId: { kind: 'client-id', pattern: '^[a-z]+$' } } });
  system('client-id-without-user-oauth-refused', 'A client id per account only with user-oauth.', { ...clone(clientIdSystem), supportedTypes: ['user-secret'], defaultType: 'user-secret', whoami: undefined, oauth: undefined });
  system('oauth-without-client-refused', 'Without a client-id parameter the system needs its own client id.', { ...clone(oauthHub), oauth: { authorizeUrl: oauthHub.oauth.authorizeUrl, tokenUrl: oauthHub.oauth.tokenUrl } });
  system('gitlab-without-client-id-refused', 'clientId is optional in the schema only for the adapter hub: a gitlab system without it is refused.', {
    baseUrl: 'https://gitlab.example.test/api/v4', adapter: 'gitlab', supportedTypes: ['user-oauth'], defaultType: 'user-oauth', secretScheme: 'Bearer',
    oauth: { authorizeUrl: 'https://gitlab.example.test/oauth/authorize', tokenUrl: 'https://gitlab.example.test/oauth/token', scopes: ['api'] },
  });
  system('placeholder-numeric-last-label-refused', 'The fixed labels right of a placeholder are DNS labels and the last is not numeric: {t}.0.0.1 with the value 127 would be a loopback address.', {
    ...clone(perAccount), baseUrl: 'https://{subdomain}.0.0.1/api', oauth: { ...perAccount.oauth, authorizeUrl: 'https://auth.example.test/a', tokenUrl: 'https://auth.example.test/t' },
  });
  system('placeholder-hex-last-label-refused', 'The last fixed label right of a placeholder starts with a letter: {t}.0x0.0x1 with the value 0x7f is 127.0.0.1 for an inet_aton style resolver.', {
    ...clone(perAccount), baseUrl: 'https://{subdomain}.0x0.0x1/api', oauth: { ...perAccount.oauth, authorizeUrl: 'https://auth.example.test/a', tokenUrl: 'https://auth.example.test/t' },
  });
  system('origin-pattern-hex-last-label-refused', 'The last literal label of an origin pattern starts with a letter (0x1 could make the host an IPv4 literal).', {
    ...clone(oauthHub), connection: { instanceUrl: { kind: 'origin', pattern: '^[a-z0-9]+\\.0x0\\.0x1$' } },
  });
  system('origin-pattern-without-fixed-suffix-refused', 'An origin pattern ends with at least two literal labels; ^[a-z0-9.-]+$ would let a user name any host.', {
    ...clone(oauthHub), connection: { instanceUrl: { kind: 'origin', pattern: '^[a-z0-9.-]+$' } },
  });
  system('origin-pattern-one-fixed-label-refused', 'One literal label on the right is not enough.', {
    ...clone(oauthHub), connection: { instanceUrl: { kind: 'origin', pattern: '^[a-z0-9-]+\\.[a-z]+\\.test$' } },
  });
}

// ---------- hub-connection-values ----------
{
  const out = writer('hub-connection-values');
  const subdomain = { kind: 'host-label', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' };
  const instanceUrl = { kind: 'origin', pattern: '^[a-z0-9-]+\\.my\\.crm\\.example\\.test$' };
  const clientId = { kind: 'client-id' };
  const values = (name, description, input) => out(name, { description, input, expected: connectionValuesDecision(input) });
  values('host-label-ok', 'One DNS label matching its pattern.', { declared: { subdomain }, values: { subdomain: 'acme' } });
  values('host-label-dot-refused', 'A dot would move the host: acme.evil is two labels.', { declared: { subdomain }, values: { subdomain: 'acme.evil' } });
  values('host-label-upper-case-refused', 'Upper case is refused, not folded.', { declared: { subdomain }, values: { subdomain: 'Acme' } });
  values('host-label-pattern-refused', 'A DNS label that does not match the pattern of the system.', { declared: { subdomain: { kind: 'host-label', pattern: '^[a-z]{3,10}$' } }, values: { subdomain: 'a1' } });
  values('missing-name-refused', 'Every declared name is given.', { declared: { subdomain }, values: {} });
  values('extra-name-refused', 'No name beyond the declared ones.', { declared: { subdomain }, values: { subdomain: 'acme', region: 'eu' } });
  values('no-parameters-ok', 'A system without parameters takes no values.', { declared: {}, values: undefined });
  values('origin-ok', 'https and a host matching the pattern.', { declared: { instanceUrl }, values: { instanceUrl: 'https://acme.my.crm.example.test' } });
  values('origin-with-path-refused', 'An origin has no path.', { declared: { instanceUrl }, values: { instanceUrl: 'https://acme.my.crm.example.test/x' } });
  values('origin-http-refused', 'Only https.', { declared: { instanceUrl }, values: { instanceUrl: 'http://acme.my.crm.example.test' } });
  values('origin-userinfo-refused', 'No userinfo.', { declared: { instanceUrl }, values: { instanceUrl: 'https://u@acme.my.crm.example.test' } });
  values('origin-other-host-refused', 'A host outside the pattern.', { declared: { instanceUrl }, values: { instanceUrl: 'https://acme.other.example.test' } });
  values('origin-ip-literal-refused', 'An IP literal (the cloud metadata address) is refused even under a pattern that matches it (such a pattern is refused at the write of the system): the last label is numeric and there is no fixed suffix.', { declared: { instanceUrl: { kind: 'origin', pattern: '^[0-9.]+$' } }, values: { instanceUrl: 'https://169.254.169.254' } });
  values('origin-hex-ip-literal-refused', 'A host that an inet_aton style resolver reads as 127.0.0.1 (0x7f.0x0.0x1) is refused: the last label does not start with a letter.', { declared: { instanceUrl: { kind: 'origin', pattern: '^[a-z0-9]+\\.0x0\\.0x1$' } }, values: { instanceUrl: 'https://0x7f.0x0.0x1' } });
  values('client-id-with-secret-ok', 'A client id per account with the client secret of the account in connectionSecret (OAuth start, confidential client).', { declared: { subdomain, clientId }, values: { subdomain: 'acme', clientId: 'app-12345' }, connectionSecret: 'test-client-secret-0001' });
  values('client-id-without-secret-refused', 'A confidential client needs connectionSecret in the OAuth start.', { declared: { subdomain, clientId }, values: { subdomain: 'acme', clientId: 'app-12345' } });
  values('client-id-public-client-ok', 'A public client (tokenEndpointAuth none) takes no secret.', { declared: { clientId }, values: { clientId: 'app-12345' }, tokenEndpointAuth: 'none' });
  values('secret-without-client-id-refused', 'connectionSecret without a client-id parameter.', { declared: { subdomain }, values: { subdomain: 'acme' }, connectionSecret: 'x' });
  values('client-id-space-refused', 'A client id is visible ASCII.', { declared: { clientId }, values: { clientId: 'app 1' }, tokenEndpointAuth: 'none' });
  const resolved = (name, description, input) => out(name, { description, kind: 'resolved', input, expected: resolvedConnection(input) });
  resolved('resolved-forwards-host-and-origin', 'resolve returns host-label and origin values, sorted by name; the client id stays in the broker.', { declared: { subdomain, instanceUrl, clientId }, values: { subdomain: 'acme', instanceUrl: 'https://acme.my.crm.example.test', clientId: 'app-12345' } });
  resolved('resolved-nothing-forwarded', 'Only a client id: nothing to forward, connection absent.', { declared: { clientId }, values: { clientId: 'app-12345' } });
}

// ---------- connection-config-header ----------
{
  const out = writer('connection-config-header');
  const header = (name, description, input) => out(name, { description, kind: 'emit', input, expected: connectionConfigHeader(input) });
  header('emit-canonical-json', 'The gateway sends the canonical JSON of ResolvedCredential.connection, keys sorted, no spaces.', { resolved: { scheme: 'Bearer', value: 'token-0001', type: 'user-oauth', connection: { subdomain: 'acme', instanceUrl: 'https://acme.my.crm.example.test' } } });
  header('emit-none-without-connection', 'No connection in the resolve: no header.', { resolved: { scheme: 'Bearer', value: 'token-0001', type: 'user-oauth' } });
  header('emit-none-without-credential', 'A request without a resolved credential carries no header.', { resolved: null });
  header('client-header-ignored', 'A header of that name sent by the client is never used and never forwarded: only the resolve counts.', { resolved: { scheme: 'Bearer', value: 'token-0001', type: 'user-oauth', connection: { subdomain: 'acme' } }, incoming: { 'X-MCP-Connection-Config': '{"subdomain":"evil"}' } });
  header('client-header-without-connection-dropped', 'The client header is dropped also when the resolve has no connection.', { resolved: { scheme: 'Bearer', value: 'token-0001', type: 'user-secret' }, incoming: { 'X-MCP-Connection-Config': '{"subdomain":"evil"}' } });
  const subdomain = { kind: 'host-label', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' };
  const read = (name, description, input) => out(name, { description, kind: 'read', input, expected: connectionConfigRead(input) });
  read('read-ok', 'The hub reads the declared names with the same checks as the broker.', { header: '{"subdomain":"acme"}', declared: { subdomain } });
  read('read-missing', 'A connector with parameters and no header: connection_required before any request.', { header: null, declared: { subdomain } });
  read('read-not-json', 'Not JSON.', { header: 'subdomain=acme', declared: { subdomain } });
  read('read-dot-refused', 'A value that is not one DNS label.', { header: '{"subdomain":"acme.evil"}', declared: { subdomain } });
  read('read-extra-name-refused', 'A name the connector does not declare.', { header: '{"subdomain":"acme","x":"y"}', declared: { subdomain } });
  read('read-not-needed', 'A connector without parameters ignores a missing header.', { header: null, declared: {} });
}

// ---------- confirmation-level ----------
{
  const out = writer('confirmation-level');
  const cloud = installationPolicy({ profile: 'cloud' }).policy;
  const enterprise = installationPolicy({ profile: 'enterprise' }).policy;
  const policy = (name, description, input) => out(name, { description, kind: 'policy', input, expected: installationPolicy(input) });
  policy('policy-enterprise-default', 'Enterprise: writes, as before; the user has nothing to choose.', { profile: 'enterprise' });
  policy('policy-cloud-default', 'Cloud: floor and default destructive, the user may raise to writes.', { profile: 'cloud' });
  policy('policy-cloud-floor-none-refused', 'The cloud floor is at least destructive: floor none is refused with the minimum of the profile (422 where an API writes the floor, a start-up error for the variable).', { profile: 'cloud', floor: 'none' });
  policy('policy-enterprise-floor-none-ok', 'Enterprise keeps the choice of the operator: floor and default none.', { profile: 'enterprise', floor: 'none', default: 'none' });
  policy('policy-default-below-floor-refused', 'A default below the floor is a start-up error.', { profile: 'enterprise', default: 'destructive' });
  policy('policy-unknown-profile-refused', 'An unknown profile is a start-up error.', { profile: 'hybrid' });
  const call = (name, description, input) => out(name, { description, kind: 'call', input, expected: confirmationRequired(input) });
  call('call-enterprise-update', 'Enterprise: UPDATE needs a code, as before.', { policy: enterprise, risk: 'UPDATE' });
  call('call-enterprise-user-level-ignored', 'Without userChoice a stored level is ignored.', { policy: enterprise, userLevel: 'none', risk: 'UPDATE' });
  call('call-cloud-update-without-code', 'Cloud default: UPDATE without a code, audited as confirmation_not_required.', { policy: cloud, risk: 'UPDATE' });
  call('call-cloud-destructive-with-code', 'Cloud default: DESTRUCTIVE needs a code.', { policy: cloud, risk: 'DESTRUCTIVE' });
  call('call-cloud-user-raised-writes', 'A cloud user who chose writes confirms UPDATE as well.', { policy: cloud, userLevel: 'writes', risk: 'UPDATE' });
  call('call-cloud-user-below-floor-ignored', 'A stored level below the floor counts as the floor.', { policy: cloud, userLevel: 'none', risk: 'DESTRUCTIVE' });
  call('call-read-only-never', 'READ_ONLY never needs a code.', { policy: enterprise, risk: 'READ_ONLY' });
  call('call-always-confirm', 'The administrator marked the tool always confirm: a code at the level none.', { policy: { floor: 'none', default: 'none', userChoice: true }, risk: 'UPDATE', alwaysConfirm: true });
  call('call-floor-none-destructive', 'Floor and default none (enterprise, the operator chose it): DESTRUCTIVE without a code.', { policy: { floor: 'none', default: 'none', userChoice: true }, risk: 'DESTRUCTIVE' });
  const choice = (name, description, input) => out(name, { description, kind: 'choice', input, expected: userLevelDecision(input) });
  choice('choice-raise-ok', 'Raising needs no step-up.', { policy: cloud, currentLevel: null, requested: 'writes' });
  choice('choice-below-floor-refused', 'Below the floor: 422.', { policy: cloud, currentLevel: null, requested: 'none' });
  choice('choice-lower-needs-step-up', 'Back from writes to destructive is lowering: 401 step_up_required without a fresh MFA.', { policy: cloud, currentLevel: 'writes', requested: 'destructive' });
  choice('choice-lower-with-step-up-ok', 'The same with a fresh step-up.', { policy: cloud, currentLevel: 'writes', requested: 'destructive', freshStepUp: true });
  choice('choice-clear-lowers', 'Clearing the choice from writes falls back to the default, so it is lowering too.', { policy: cloud, currentLevel: 'writes', requested: null });
  choice('choice-fixed-enterprise', 'Without userChoice: 409.', { policy: enterprise, currentLevel: null, requested: 'writes' });
  choice('choice-unknown-level', 'An unknown level: 400.', { policy: cloud, currentLevel: null, requested: 'all' });
}

// ---------- implicit-groups ----------
{
  const out = writer('implicit-groups');
  const cloudConfig = { enabled: true, whenMemberOf: 'plan-free', risks: ['read', 'write', 'destructive'], excludeSystems: [] };
  const systems = ['github', 'jira', 'notes'];
  const groups = (name, description, input) => {
    const withType = { principalType: 'user', ...input };
    out(name, { description, kind: 'groups', input: withType, expected: implicitGroups(withType) });
  };
  groups('cloud-member-gets-every-system', 'A member of plan-free gets read, write and destructive of every registered system.', { profile: 'cloud', config: cloudConfig, idpGroups: ['plan-free'], systems });
  groups('cloud-not-member', 'Not a member of the plan group: only the own groups.', { profile: 'cloud', config: cloudConfig, idpGroups: ['mcp-jira-read'], systems });
  groups('cloud-read-only-plan', 'A plan with read only.', { profile: 'cloud', config: { ...cloudConfig, risks: ['read'] }, idpGroups: ['plan-free'], systems });
  groups('cloud-excluded-system', 'An excluded system gets nothing.', { profile: 'cloud', config: { ...cloudConfig, excludeSystems: ['jira'] }, idpGroups: ['plan-free'], systems });
  groups('cloud-keeps-own-groups', 'The groups of the IdP stay, also an additional group the IdP gives; the expansion never adds one.', { profile: 'cloud', config: cloudConfig, idpGroups: ['plan-free', 'mcp-notes-ops', 'mcp-platform-admin'], systems: ['notes'] });
  groups('cloud-internal-jwt-one-system', 'In the internal JWT to one server only the implicit groups of its system go into grp.', { profile: 'cloud', config: cloudConfig, idpGroups: ['plan-free', 'mcp-jira-read'], systems, forSystem: 'github' });
  groups('cloud-without-plan-condition', 'whenMemberOf null: every signed-in user.', { profile: 'cloud', config: { ...cloudConfig, whenMemberOf: null }, idpGroups: [], systems: ['github'] });
  groups('cloud-agent-gets-none', 'An agent (pty agent, also a service account of the IdP registered as an agent) gets no implicit groups, even as a member of the plan group.', { profile: 'cloud', config: cloudConfig, idpGroups: ['plan-free', 'mcp-notes-read'], systems, principalType: 'agent' });
  groups('cloud-delegated-gets-none', 'A delegated call gets no implicit groups.', { profile: 'cloud', config: cloudConfig, idpGroups: ['plan-free'], systems, principalType: 'delegated' });
  groups('cloud-without-principal-type-gets-none', 'Without principalType the caller is not taken for a human (fail closed): no implicit groups.', { profile: 'cloud', config: cloudConfig, idpGroups: ['plan-free'], systems, principalType: null });
  groups('disabled', 'Disabled: the groups of the IdP only, as before.', { profile: 'enterprise', config: { enabled: false }, idpGroups: ['mcp-jira-read', 'plan-free'], systems });
  const config = (name, description, input) => out(name, { description, kind: 'config', input, expected: implicitGroupsConfigDecision(input) });
  config('config-enterprise-refused', 'The profile enterprise refuses implicit groups at start-up.', { profile: 'enterprise', config: cloudConfig });
  config('config-unknown-risk-refused', 'A suffix other than read, write and destructive (an additional group) is a start-up error.', { profile: 'cloud', config: { ...cloudConfig, risks: ['read', 'ops'] } });
  config('config-cloud-ok', 'The cloud configuration.', { profile: 'cloud', config: cloudConfig });
}

// ---------- foreign-catalog (bounded maps and unions) ----------
{
  const out = writer('foreign-catalog');
  const emptyConfig = { tools: {}, resources: {}, resourceTemplates: {}, prompts: {}, schemaLimits: {} };
  const catalog = (name, description, inputSchema) => {
    const input = { lists: { tools: [{ name: 'update_record', inputSchema }] }, config: emptyConfig };
    out(name, { description, input, expected: catalogEntries(input) });
  };
  catalog('schema-nullable-union-kept', 'A nullable property (anyOf with null): the connector drops the null branch as adapter 2.x did, so the tool stays with the same hash.', {
    type: 'object', properties: { owner: { anyOf: [{ type: 'string' }, { type: 'null' }] } },
  });
  catalog('schema-prefix-items-combinator-skipped', 'prefixItems are checked like items: a forbidden combinator in one skips the tool, so the manifest stays valid.', {
    type: 'object', properties: { pair: { type: 'array', items: { type: 'string' }, prefixItems: [{ not: { type: 'string' } }] } },
  });
  catalog('schema-map-kept', 'A map of strings: the connector gives it maxProperties and propertyNames from schemaLimits, so the tool stays.', {
    type: 'object', properties: { fields: { type: 'object', additionalProperties: { type: 'string' } } },
  });
  catalog('schema-union-one-branch-kept', 'A union of one branch is merged into that branch, as adapter 2.x did.', {
    type: 'object', properties: { owner: { anyOf: [{ type: 'string' }] } },
  });
  catalog('schema-union-with-type-skipped', 'type next to the union: not flattened, and the rule refuses it.', {
    type: 'object', properties: { owner: { type: 'string', oneOf: [{ type: 'string' }, { type: 'null' }] } },
  });
  catalog('schema-allof-one-branch-kept', 'allOf of one branch is merged into that branch, as adapter 2.x did.', {
    type: 'object', properties: { owner: { allOf: [{ type: 'string' }] } },
  });
  catalog('schema-allof-two-branches-skipped', 'allOf of two branches stays outside the rule.', {
    type: 'object', properties: { owner: { allOf: [{ type: 'string' }, { maxLength: 10 }] } },
  });
  catalog('schema-two-types-and-null-kept', 'A union of two types and null keeps its shape (2 to 8 branches, a branch may be null).', {
    type: 'object', properties: { value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] } },
  });
  catalog('schema-nested-union-skipped', 'A union under a branch of a union, at any depth, is outside the rule.', {
    type: 'object', properties: { target: { oneOf: [{ type: 'object', properties: { id: { anyOf: [{ type: 'string' }, { type: 'integer' }] } } }, { type: 'string' }] } },
  });
  catalog('schema-map-with-properties-skipped', 'properties next to a value schema: the gateway would refuse the whole manifest, so the connector skips the tool.', {
    type: 'object', properties: { fields: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: { type: 'string' } } },
  });
  catalog('schema-map-property-names-format-skipped', 'propertyNames with format: only type, maxLength, minLength and pattern are allowed, so the tool is skipped.', {
    type: 'object', properties: { fields: { type: 'object', additionalProperties: { type: 'string' }, propertyNames: { type: 'string', format: 'email' } } },
  });
  catalog('schema-map-key-pattern-redos-skipped', 'A key pattern with a nested quantifier is outside the grammar of patterns.', {
    type: 'object', properties: { fields: { type: 'object', additionalProperties: { type: 'string' }, propertyNames: { type: 'string', pattern: '^(a+)+$' } } },
  });
  catalog('schema-ref-unresolved-skipped', 'A reference that is not local or does not resolve.', {
    type: 'object', properties: { owner: { $ref: 'https://schemas.example.test/owner.json' } },
  });
}

// ---------- foreign-schema-flatten (adapter 2.x compatibility of definitionHash) ----------
{
  const out = writer('foreign-schema-flatten');
  const flatten = (name, description, schema) => out(name, { description, input: { schema }, expected: flattenForeignSchema(schema) });
  flatten('nullable-anyof', 'anyOf [string, null] becomes string; the outer description stays.', {
    type: 'object', properties: { owner: { description: 'Account id', anyOf: [{ type: 'string', maxLength: 64 }, { type: 'null' }] } },
  });
  flatten('one-branch-anyof', 'anyOf with one branch becomes that branch.', {
    type: 'object', properties: { owner: { anyOf: [{ type: 'string', maxLength: 64 }] } },
  });
  flatten('allof-ref', 'allOf [{$ref}] resolves the local reference and merges it; $defs goes away.', {
    type: 'object', properties: { owner: { allOf: [{ $ref: '#/$defs/Owner' }], description: 'Owner' } }, $defs: { Owner: { type: 'string', maxLength: 64, description: 'From the definition' } },
  });
  flatten('type-array-nullable', 'type [string, null] becomes string.', {
    type: 'object', properties: { owner: { type: ['string', 'null'], maxLength: 64 } },
  });
  flatten('two-branches-kept', 'Two branches other than null are a union: left as it is, the rule decides.', {
    type: 'object', properties: { value: { anyOf: [{ type: 'string', maxLength: 8 }, { type: 'integer', minimum: 0, maximum: 9 }, { type: 'null' }] } },
  });
  flatten('type-next-to-union-kept', 'A union with type next to it is not flattened (the rule refuses it).', {
    type: 'object', properties: { owner: { type: 'string', oneOf: [{ type: 'string' }, { type: 'null' }] } },
  });
  flatten('ref-unresolved', 'A reference that does not resolve: the tool is skipped.', {
    type: 'object', properties: { owner: { $ref: '#/$defs/Missing' } },
  });
}

// ---------- scope-type-grants ----------
{
  const out = writer('scope-type-grants');
  const resourceTypes = [
    { type: 'Jira::Project', scopePattern: '^Jira::Project/[A-Z][A-Z0-9]{1,9}$' },
    { type: 'Jira::Issue' },
  ];
  const jira = { scopeTypeGrants: [{ group: 'mcp-jira-write', types: ['Jira::Project'] }] };
  const write = (name, description, input) => out(name, { description, kind: 'write', input, expected: scopeTypeGrantsWriteDecision(input) });
  write('write-cloud-ok', 'Cloud: the write group of Jira gets every project. With implicit groups every cloud user is in mcp-jira-write, so this gives every user all projects.', { profile: 'cloud', document: jira, resourceTypes });
  write('write-enterprise-refused', 'Enterprise refuses every write.', { profile: 'enterprise', document: jira, resourceTypes });
  write('write-enterprise-empty-refused', 'Enterprise refuses an empty document too.', { profile: 'enterprise', document: { scopeTypeGrants: [] }, resourceTypes });
  write('write-group-outside-mcp-refused', 'A group outside mcp- is refused with 422, not stored and skipped later.', { profile: 'cloud', document: { scopeTypeGrants: [{ group: 'plan-free', types: ['Jira::Project'] }] }, resourceTypes });
  write('write-group-duplicate-refused', 'A group is listed once.', { profile: 'cloud', document: { scopeTypeGrants: [jira.scopeTypeGrants[0], jira.scopeTypeGrants[0]] }, resourceTypes });
  write('write-unknown-type-refused', 'A type no registered server declares.', { profile: 'cloud', document: { scopeTypeGrants: [{ group: 'mcp-jira-write', types: ['Jira::Board'] }] }, resourceTypes });
  write('write-type-without-scope-pattern-refused', 'A type without scopePattern has no scopes to grant.', { profile: 'cloud', document: { scopeTypeGrants: [{ group: 'mcp-jira-write', types: ['Jira::Issue'] }] }, resourceTypes });
  const applied = (name, description, input) => out(name, { description, kind: 'applied', input, expected: appliedScopeTypeGrants(input) });
  applied('applied-cloud', 'Cloud: the stored document goes to the builder and to PolicyData.', { profile: 'cloud', document: jira });
  applied('applied-enterprise-ignores-stored', 'Enterprise ignores a document stored earlier under cloud: nothing reaches the builder or PolicyData.', { profile: 'enterprise', document: jira });
}

// ---------- connector-foreign: the connection header is never forwarded ----------
{
  const out = writer('connector-foreign');
  const input = {
    config: { auth: { mode: 'user-secret', header: { name: 'Authorization', template: '{scheme} {credential}' } } },
    incoming: { Authorization: 'Bearer <internal-jwt>', 'X-MCP-Credential': 'Bearer abc123', 'X-MCP-Credential-Type': 'user-secret', 'X-MCP-Connection-Config': '{"subdomain":"acme"}' },
    kind: 'call',
  };
  out('x-mcp-connection-config-not-forwarded', { description: 'The connection parameters of a hub system never reach a foreign server: the connector forwards no X-MCP-* header.', kind: 'headers', input, expected: foreignRequestHeaders(input) });
}
