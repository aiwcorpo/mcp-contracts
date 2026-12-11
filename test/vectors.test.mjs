import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, X509Certificate } from 'node:crypto';
import canonicalize from 'canonicalize';
import { createAjv, dereferenceOpenApi, formatErrors, listJson, path, readJson, schemaValidator } from '../scripts/lib/contracts.mjs';
import { definitionHash, manifestEntryHash, manifestPrimitiveHash, policiesHash, primitiveHash, promptKind } from '../scripts/lib/definition-hash.mjs';
import { grammarViolation, manifestRuleViolations } from '../scripts/lib/manifest-rules.mjs';
import { acceptRevision, ackOutcome, gatewayCall, policyDataGate, pushBodyCheck, pushDecision } from '../scripts/lib/policy-data-gate.mjs';
import { catalogActions, catalogActionsOfEntries, catalogStatus } from '../scripts/lib/catalog-actions.mjs';
import { argumentsHash, firstCall, firstCallsInOrder, retriesInOrder, retry } from '../scripts/lib/confirmation.mjs';
import { openCursor } from '../scripts/lib/activity-cursor.mjs';
import { aggregateCall } from '../scripts/lib/activity-calls.mjs';
import { gatewayAuthenticationResponse, idpTokenClaimsDecision, keyDecision, protectedResourceMetadata } from '../scripts/lib/gateway-authentication.mjs';
import { applyFilter, applyPrimitiveFilter, callDecision, checkRoute, InvalidFilter, parseFilter, sessionDecision, sessionMatches, streamOpenDecision } from '../scripts/lib/endpoint-filter.mjs';
import { listedNames, visibleEntries, auditThrottle, issueCursor, listChangedNotification, listChangedSequence, listChangedStateless, page, readCursor, routeCall, serverAvailable, visibleTools } from '../scripts/lib/endpoint-aggregate.mjs';
import { composeQuery, mcpEndpoint } from '../scripts/lib/mcp-endpoint.mjs';
import { killSwitchDecision, primitiveSwitchDecision } from '../scripts/lib/kill-switch.mjs';
import { matchTemplate, resolveUri } from '../scripts/lib/resource-uri.mjs';
import { renderPrompt } from '../scripts/lib/prompt-render.mjs';
import { capabilities, filterLinkBlocks, methodAnswer, promptGetDecision, rateLimitedAnswer, readDecision, resultFields } from '../scripts/lib/resources-endpoint.mjs';
import { agentSwitchDecision, agentToolDecision, agentWriteDecision, classifyCaller, listAgentsDecision, policyDataBodyFor, revisionAfterChange, serverAzpDecision } from '../scripts/lib/agents.mjs';
import { agentsAllowedWrite, brokerEligibility } from '../scripts/lib/broker-eligibility.mjs';
import { manifestPullDecision } from '../scripts/lib/adapter-registry.mjs';
import { adapterToolState, approveDecision, approvePrimitiveDecision, pullDecision, pullPrimitiveDecision } from '../scripts/lib/registry-approval.mjs';
import { addressDecision, hostDecision, urlDecision } from '../scripts/lib/address-policy.mjs';
import { approveConnectionDecision, emissionDecision, connectionCheck, expectedSystemDecision, firstConnection, toolAvailability } from '../scripts/lib/server-connection.mjs';

const ajv = createAjv();

test('definition-hash vectors: canonical form and sha256', () => {
  const vectors = listJson('test-vectors', 'definition-hash');
  assert.ok(vectors.length >= 5);
  const byName = Object.fromEntries(vectors.map((v) => [v.name, v.data]));
  for (const { name, data } of vectors) {
    if (data.input.kind !== undefined) {
      const { canonical, hash } = primitiveHash(data.input);
      assert.equal(canonical, data.canonical, name);
      assert.equal(hash, data.expected, name);
      if (data.sameAs) assert.equal(data.expected, byName[data.sameAs].expected, `${name} sameAs`);
      if (data.differsFrom) assert.notEqual(data.expected, byName[data.differsFrom].expected, `${name} differsFrom`);
      continue;
    }
    const { tool, manifestEntry, server } = data.input;
    const inputSchema = structuredClone(tool.inputSchema);
    if (inputSchema.properties?.confirmation_code) {
      delete inputSchema.properties.confirmation_code;
      inputSchema.required = (inputSchema.required ?? []).filter((r) => r !== 'confirmation_code');
    }
    const flat = {
      name: tool.name, ...(tool.title !== undefined && { title: tool.title }), description: tool.description, inputSchema,
      ...(tool.outputSchema !== undefined && { outputSchema: tool.outputSchema }),
      ...(tool.annotations !== undefined && { annotations: tool.annotations }),
      ...(manifestEntry.risk !== undefined && { risk: manifestEntry.risk }), ...(manifestEntry.action !== undefined && { action: manifestEntry.action }),
      ...(manifestEntry.additionalGroup !== undefined && { additionalGroup: manifestEntry.additionalGroup }),
      resourceRefs: manifestEntry.resourceRefs ?? [],
      system: server.system, credential: server.credential,
    };
    assert.equal(canonicalize(flat), data.canonical, name);
    assert.equal('sha256:' + createHash('sha256').update(data.canonical, 'utf8').digest('hex'), data.expected, name);
    if (data.sameAs) assert.equal(data.expected, byName[data.sameAs].expected, `${name} sameAs`);
    if (data.differsFrom) assert.notEqual(data.expected, byName[data.differsFrom].expected, `${name} differsFrom`);
  }
});

test('definitionHash refuses a definition member it does not cover, as DefinitionHash does', () => {
  const { input, expected } = readJson('test-vectors/definition-hash/get-issue.json');
  assert.equal(definitionHash(input).hash, expected);
  for (const extra of [{ _meta: { note: 'x' } }, { icons: [] }]) {
    assert.throws(() => definitionHash({ ...input, tool: { ...input.tool, ...extra } }), /not covered by definitionHash/);
  }
});

test('manifest vectors: schema plus semantic rules', () => {
  const validate = schemaValidator(ajv, 'server-manifest.schema.json');
  for (const { name, data } of listJson('test-vectors', 'manifests')) {
    const schemaOk = validate(data.manifest);
    const schemaErrors = formatErrors(validate.errors);
    const violations = schemaOk ? manifestRuleViolations(data.manifest) : ['schema'];
    if (data.expected.valid) {
      assert.deepEqual(violations, [], `${name}: ${schemaErrors}`);
    } else {
      assert.ok(violations.includes(data.expected.rule), `${name}: expected ${data.expected.rule}, got ${violations}`);
    }
  }
});

test('pattern grammar refuses neighbouring variable-width atoms whose characters overlap, as PatternGrammar does', () => {
  for (const pattern of ['^a*a*a*a*a*$', '^[a-z]+[a-z0-9]*$', '^a{2,}b*a+$', '^.*a+$', '^(?:a*)(?:a*)$', '^a*(?:)a*$', '^a*(?:-x)?a*$',
    '^a{0,1000}a{0,1000}$', '^a{0,1024}a{0,1024}$', '^a?a?a?a?a$', '^\\x61*\\x61*$', '^\\x61*\\u0061*$', '^\\p{L}*\\p{L}*$', '^\\pL*\\pL*$']) {
    assert.equal(grammarViolation(pattern), 'neighbouring quantified atoms overlap', pattern);
  }
  for (const pattern of ['^[a-z]+-[a-z]+\\.[0-9]*$', '^-?[0-9]+$', '^a(?:b|c)a*$', '^(?:ab)(?:ab)$', '^\\x61*\\x62*$', '^\\x61+-\\x61+$']) {
    assert.equal(grammarViolation(pattern), null, pattern);
  }
});

test('definitionHash recomputed from each valid manifest equals the declared one (CC-005)', () => {
  for (const { name, data } of listJson('test-vectors', 'manifests').filter((v) => v.data.expected.valid)) {
    for (const tool of data.manifest.tools) {
      assert.equal(manifestEntryHash(data.manifest, tool), tool.definitionHash, `${name}: ${tool.name}`);
    }
    for (const [kind, key] of [['resource', 'resources'], ['resourceTemplate', 'resourceTemplates'], [promptKind(data.manifest), 'prompts']]) {
      for (const entry of data.manifest[key] ?? []) {
        assert.equal(manifestPrimitiveHash(data.manifest, kind, entry), entry.definitionHash, `${name}: ${entry.name}`);
      }
    }
  }
});

test('ReturnPath vectors (CC-032)', async () => {
  const spec = await dereferenceOpenApi('credential-broker.v1.yaml');
  const validate = ajv.compile(structuredClone(spec.components.schemas.ReturnPath));
  const vectors = listJson('test-vectors', 'return-paths');
  assert.ok(vectors.length >= 5);
  for (const { name, data } of vectors) assert.equal(validate(data.value), data.expected.valid, name);
});

test('resource id vectors match the declarations of the example systems (CC-056)', () => {
  const vectors = listJson('test-vectors', 'resource-ids');
  assert.ok(vectors.length >= 10);
  for (const { name, data } of vectors) {
    const pattern = data.kind === 'resource' ? 'idPattern' : 'scopePattern';
    const declaration = readJson(data.resourceTypes).find((d) => d.type === data.type);
    const regex = declaration[pattern] === undefined ? undefined : new RegExp(declaration[pattern], 'u');
    const ok = (id) => regex !== undefined && id.length <= 1024 && regex.test(id);
    for (const id of data.valid) assert.ok(ok(id), `${name}: ${JSON.stringify(id)} should be valid`);
    for (const id of data.invalid) assert.ok(!ok(id), `${name}: ${JSON.stringify(id)} should be invalid`);
  }
});

test('policy data gate vectors: a server evaluates only approved policies with data as new as the token (7.0.0, CC-249)', () => {
  const vectors = listJson('test-vectors', 'policy-data-gate');
  assert.ok(vectors.some((v) => v.data.expected.decision === 'continue') && vectors.some((v) => v.data.expected.decision === 'deny'));
  for (const { name, data } of vectors) {
    if ('previous' in data.input) { assert.deepEqual(revisionAfterChange(data.input), data.expected, name); assert.ok(data.expected.revision > data.input.previous, name); continue; }
    if ('allowedAgentClients' in data.input) { assert.deepEqual(serverAzpDecision(data.input), data.expected, name); continue; }
    assert.deepEqual(policyDataGate(data.input), data.expected, name);
    // the connector and the sidecar of an adapter have refusals of their own (config_missing, policy_forbid), covered by their expected values.
    if (data.expected.decision === 'deny' && data.input.receiverMode !== 'connector' && data.input.receiverMode !== 'adapter') {
      // Only a server that is behind asks the gateway to push; every other refusal is final.
      const stale = data.expected.reason === 'policy_data_stale';
      assert.equal(data.expected.errorCode, stale ? 'policy_data_stale' : 'upstream_unavailable', name);
      assert.equal(data.expected.gatewayAction, stale ? 'push_and_retry_once' : 'none', name);
    }
  }
  assert.ok(acceptRevision(null, 1) && acceptRevision(5, 6) && !acceptRevision(5, 5) && !acceptRevision(5, 4));
});

test('policy data push vectors: replacement rule and the push-and-retry of the gateway (CC-249)', () => {
  const vectors = listJson('test-vectors', 'policy-data-push');
  assert.ok(vectors.length >= 9);
  for (const { name, data } of vectors) {
    if ('agents' in data.input) {
      assert.deepEqual(policyDataBodyFor(data.input), data.expected, name);
      assert.equal(data.expected.includesAllowedAgentClients, emissionDecision({ receiver: 'server', contractsVersion: data.input.contractsVersion }).emit, `${name}: same condition as the emission of claims (CC-266)`);
      if (!data.expected.includesAllowedAgentClients) assert.ok(!('allowedAgentClients' in data.expected), `${name}: the field is left out, not sent empty`);
      continue;
    }
    const actual = 'offered' in data.input ? pushDecision(data.input) : 'bodyRevision' in data.input ? pushBodyCheck(data.input) : 'ack' in data.input ? ackOutcome(data.input) : gatewayCall(data.input);
    assert.deepEqual(actual, data.expected, name);
    // One push and one repeat at most: there is no third attempt.
    if ('gateway' in data.input) assert.ok(data.expected.calls <= 2 && data.expected.pushes <= 1, name);
  }
});

test('address refusal vectors: loopback, link-local, unspecified and multicast are refused, also behind IPv4-mapped forms (CC-249)', () => {
  const vectors = listJson('test-vectors', 'address-refusal');
  assert.ok(vectors.length >= 30);
  const classes = new Set();
  for (const { name, data } of vectors) {
    const kind = Object.keys(data.input)[0];
    const refused = data.input.refusedAddresses ?? [];
    const actual = kind === 'address' ? addressDecision(data.input.address, refused)
      : kind === 'resolved' ? hostDecision(data.input.resolved, refused)
        : urlDecision(data.input.url, refused);
    assert.deepEqual(actual, data.expected, name);
    if (data.expected.class) classes.add(data.expected.class);
  }
  assert.deepEqual([...classes].sort(), ['broadcast', 'link_local', 'loopback', 'metadata', 'multicast', 'not_an_address', 'refused_by_configuration', 'unspecified']);
  for (const address of ['127.0.0.1', '::1', '169.254.169.254', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '0.0.0.0', '::', '224.0.0.251', 'ff02::1', '255.255.255.255', 'fd00:ec2::254', '100.100.100.200', '192.0.0.192', '::ffff:6464:64c8', '::ffff:c000:c0', '64:ff9b::6464:64c8', '64:ff9b::c000:c0']) {
    assert.ok(vectors.some((v) => v.data.input.address === address && !v.data.expected.allowed), `no refusal vector for ${address}`);
  }
});

test('connection vectors: first connection, trust modes, approval (CC-249)', () => {
  const vectors = listJson('test-vectors', 'server-connection');
  assert.ok(vectors.length >= 20 && vectors.some((v) => v.data.kind === 'emission'));
  for (const { name, data } of vectors.filter((v) => !['createServer', 'deriveCredential', 'connectionOptionsView'].includes(v.data.kind) && !v.name.startsWith('emission-prompt') && !v.name.startsWith('emission-connector-config'))) {
    const input = data.input[data.kind];
    const actual = { firstConnection, availability: toolAvailability, check: connectionCheck, approve: approveConnectionDecision, addSystem: expectedSystemDecision, emission: emissionDecision }[data.kind](input);
    assert.deepEqual(actual, data.expected, name);
    if (data.kind === 'firstConnection') {
      assert.ok(Object.values(actual.tools).every((status) => status === 'pending_approval'), `${name}: every tool is pending, a READ_ONLY one too`);
      assert.deepEqual(actual.listed, [], name);
    }
  }
});

test('certificate fingerprint vectors: SHA-256 of the DER, sha256:<lower-case hex> (CC-249)', () => {
  const validate = schemaValidator(ajv, 'common.schema.json#/$defs/CertificateFingerprint');
  const vectors = listJson('test-vectors', 'certificate-fingerprint');
  assert.ok(vectors.length >= 10);
  for (const { name, data } of vectors) {
    if (name.startsWith('format-')) {
      assert.equal(validate(data.fingerprint), data.expected.valid, name);
    } else if (name === 'renewal-changes-the-fingerprint.json') {
      const presented = createHash('sha256').update(new X509Certificate(data.presented.certificatePem).raw).digest('hex');
      assert.equal(`sha256:${presented}`, data.presented.fingerprint, name);
      assert.equal(data.approved === data.presented.fingerprint, data.expected.matches, name);
    } else {
      const der = new X509Certificate(data.certificatePem).raw;
      assert.equal(der.toString('base64'), data.derBase64, name);
      const computed = `sha256:${createHash('sha256').update(der).digest('hex')}`;
      assert.equal(computed, data.expected.fingerprint, name);
      assert.ok(validate(computed), name);
      assert.equal(computed === (data.claimedFingerprint ?? computed), data.expected.matches, name);
    }
  }
  assert.deepEqual(new X509Certificate(vectors.find((v) => v.name === 'self-signed-ec.json').data.certificatePem).subjectAltName.split(', '), ['DNS:mcp-notes', 'IP Address:10.20.0.15']);
});

test('policiesHash vectors: canonical form and sha256 of policies and resourceTypes (C6, 7.0.0)', () => {
  const vectors = listJson('test-vectors', 'policies-hash');
  assert.ok(vectors.length >= 3);
  for (const { name, data } of vectors) {
    assert.equal(canonicalize({ policies: data.policies, resourceTypes: data.resourceTypes }), data.canonical, name);
    assert.deepEqual(policiesHash(data.policies, data.resourceTypes), { canonical: data.canonical, hash: data.expected }, name);
  }
});

test('the jira and notes fragments in the manifest vectors are the files of the repository', () => {
  for (const [vector, dir] of [['valid-jira', 'cedar/examples/systems/jira'], ['valid-notes-system', 'test-vectors/fixtures/notes']]) {
    const { manifest } = readJson('test-vectors', 'manifests', `${vector}.json`);
    assert.equal(manifest.policies.schema, readFileSync(path(dir, 'schema.cedarschema'), 'utf8'), vector);
    assert.deepEqual(manifest.resourceTypes, readJson(dir, 'resource-types.json'), vector);
    for (const file of manifest.policies.files) assert.equal(file.text, readFileSync(path(dir, file.name), 'utf8'), `${vector}: ${file.name}`);
  }
});

test('login failure redirect vectors (CC-051)', async () => {
  const spec = await dereferenceOpenApi('portal-bff.v1.yaml');
  const codes = spec.components.schemas.LoginErrorCode.enum;
  const allowed = new Set(codes.map((c) => `/?loginError=${c}`));
  const vectors = listJson('test-vectors', 'login-redirects');
  assert.equal(vectors.filter((v) => v.data.expected.valid).length, codes.length);
  for (const { name, data } of vectors) assert.equal(allowed.has(data.location), data.expected.valid, name);
});

test('UntrustedText vectors (CC-072)', () => {
  const validate = schemaValidator(ajv, 'common.schema.json#/$defs/UntrustedText');
  const vectors = listJson('test-vectors', 'untrusted-text');
  assert.ok(vectors.some((v) => v.data.expected.valid) && vectors.some((v) => !v.data.expected.valid));
  for (const { name, data } of vectors) assert.equal(validate(data.value), data.expected.valid, `${name}: ${formatErrors(validate.errors)}`);
});

const toSeconds = (iso) => (iso === undefined ? undefined : Date.parse(iso) / 1000);

// Reference rules of C11 (CC-091): the gateway binds a pending call to (sub, serverId, tool, sha256 of the canonical
// arguments without confirmation_code), valid 120 s with 3 attempts, and maps the answer of the broker.
test('confirmation vectors: first call and retry (CC-091)', () => {
  const vectors = listJson('test-vectors', 'confirmation-binding');
  assert.ok(vectors.some((v) => v.data.kind === 'retry') && vectors.some((v) => v.data.kind === 'first-call'));
  for (const { name, data } of vectors) {
    if (data.kind === 'first-calls-parallel') {
      const { results, pendingIds } = firstCallsInOrder({
        authenticator: data.authenticator, pendingCalls: data.pendingCalls.map((p) => ({ ...p, createdAt: toSeconds(p.createdAt), previewViewedAt: toSeconds(p.previewViewedAt), cancelledAt: toSeconds(p.cancelledAt) })),
        pendingLimit: data.pendingLimit, calls: data.calls, steps: data.steps, at: toSeconds(data.at),
      });
      const calls = results.map((r) => (r.previewed === undefined && r.cancelled === undefined ? r : null));
      if (data.expected.burns) assert.deepEqual(results.map((r) => (r.cancelled === undefined ? null : (r.cancelled ? r.burnedCodes : null))), data.expected.burns, name);
      if (data.expected.cancels) assert.deepEqual(results.map((r) => (r.cancelled === undefined ? null : (r.cancelled ? true : r.status))), data.expected.cancels, name);
      assert.deepEqual(calls.map((r) => (r === null ? [] : (r.supersededIds ?? []))), data.expected.supersededIds, name);
      if (data.expected.outcomes) assert.deepEqual(calls.map((r) => (r === null ? null : r.outcome)), data.expected.outcomes, name);
      if (data.expected.previews) assert.deepEqual(results.map((r) => (r.previewed === false ? r.status : null)), data.expected.previews, name);
      assert.deepEqual(pendingIds, data.expected.pendingIds, name);
      assert.ok(pendingIds.length <= 1, `${name}: at most one pending DESTRUCTIVE call`);
    } else if (data.kind === 'retries-parallel') {
      const actual = retriesInOrder({ pending: { ...data.pending, createdAt: toSeconds(data.pending.createdAt) }, attempts: data.attempts, at: toSeconds(data.at) });
      assert.deepEqual(actual, data.expected, name);
    } else if (data.kind === 'first-call') {
      const actual = firstCall({
        authenticator: data.authenticator,
        pendingCalls: data.pendingCalls.map((p) => ({ ...p, createdAt: toSeconds(p.createdAt), previewViewedAt: toSeconds(p.previewViewedAt), cancelledAt: toSeconds(p.cancelledAt) })),
        pendingLimit: data.pendingLimit, call: data.call, at: toSeconds(data.at), burn: data.burn,
      });
      const { expiresAt, ...rest } = actual;
      const expected = { ...data.expected };
      const expectedExpires = toSeconds(expected.expiresAt);
      delete expected.expiresAt;
      assert.deepEqual(rest, expected, name);
      assert.equal(expiresAt, expectedExpires, `${name}: expiresAt`);
    } else {
      const actual = retry({
        pending: data.pending === null ? null : { ...data.pending, createdAt: toSeconds(data.pending.createdAt), previewViewedAt: toSeconds(data.pending.previewViewedAt), cancelledAt: toSeconds(data.pending.cancelledAt) },
        attempt: data.attempt, verification: data.verification, at: toSeconds(data.attempt.at),
      });
      assert.deepEqual(actual, data.expected, name);
    }
  }
});

test('confirmation vectors: code format and the pending argument hash are consistent (CC-091)', () => {
  const pattern = new RegExp(readJson('schemas', 'common.schema.json').$defs.ConfirmationCode.pattern);
  for (const { name, data } of listJson('test-vectors', 'confirmation-binding').filter((v) => v.data.kind === 'retry')) {
    assert.ok(pattern.test(data.attempt.arguments.confirmation_code), name);
    if (data.expected.outcome === 'execute') assert.equal(argumentsHash(data.attempt.arguments), data.pending.argsSha256, `${name}: executed arguments are the pending ones`);
  }
});

test('valid-jira manifest uses the hashes from definition-hash vectors', () => {
  const manifest = readJson('test-vectors', 'manifests', 'valid-jira.json').manifest;
  for (const tool of manifest.tools) {
    const vector = readJson('test-vectors', 'definition-hash', `${tool.name.replaceAll('_', '-')}.json`);
    assert.equal(tool.definitionHash, vector.expected, tool.name);
  }
});

for (const [dir, schema, field] of [
  ['audit-events', 'audit-event.schema.json', 'event'],
  ['tool-errors', 'tool-error.schema.json', 'error'],
]) {
  test(`${dir} vectors match ${schema}`, () => {
    const validate = schemaValidator(ajv, schema);
    const vectors = listJson('test-vectors', dir);
    assert.ok(vectors.some((v) => v.data.expected.valid) && vectors.some((v) => !v.data.expected.valid));
    for (const { name, data } of vectors) {
      assert.equal(validate(data[field]), data.expected.valid, `${name}: ${formatErrors(validate.errors)}`);
    }
  });
}

test('every C10 code has a valid tool-error vector', () => {
  const codes = readJson('schemas', 'common.schema.json').$defs.ErrorCode.enum;
  const covered = new Set(listJson('test-vectors', 'tool-errors').filter((v) => v.data.expected.valid).map((v) => v.data.error.error));
  for (const code of codes) assert.ok(covered.has(code), code);
});

test('connectError redirect vectors (CC-086)', async () => {
  const spec = await dereferenceOpenApi('portal-bff.v1.yaml');
  const codes = spec.components.schemas.ConnectErrorCode.enum;
  const allowed = new Set([
    '/?loginError=session_expired', '/catalog?connected=gitlab',
    ...codes.map((c) => `/catalog?connectError=${c}`),
    ...codes.map((c) => `/connect/gitlab?step=2&connectError=${c}`),
    ...codes.map((c) => `/catalog?connectError=${c}&system=gitlab`),
  ]);
  const vectors = listJson('test-vectors', 'connect-redirects');
  for (const code of codes) assert.ok(vectors.some((v) => v.data.expected.valid && v.data.location.endsWith(`connectError=${code}`)), code);
  for (const { name, data } of vectors) assert.equal(allowed.has(data.location), data.expected.valid, name);
});

test('catalog action vectors (CC-083)', async () => {
  const spec = await dereferenceOpenApi('portal-bff.v1.yaml');
  const statuses = spec.components.schemas.CatalogStatus.enum;
  const actions = new Set(spec.components.schemas.CatalogAction.enum);
  const vectors = listJson('test-vectors', 'catalog-actions');
  for (const status of statuses) assert.ok(vectors.some((v) => v.data.input.status === status), status);
  for (const { name, data } of vectors) {
    if (data.expected.status) { assert.equal(catalogStatus(data.input), data.expected.status, name); continue; }
    assert.deepEqual((data.input.entries ? catalogActionsOfEntries : catalogActions)(data.input), data.expected.actions, name);
    for (const a of data.expected.actions) assert.ok(actions.has(a), `${name}: ${a}`);
  }
});

test('gateway answers to rejected and unavailable authentication (CC-124)', () => {
  const vectors = listJson('test-vectors', 'gateway-authentication');
  assert.ok(vectors.some((v) => v.data.expected.status === 401) && vectors.some((v) => v.data.expected.status === 503));
  const validateError = schemaValidator(ajv, 'tool-error.schema.json');
  for (const { name, data } of vectors) {
    if ('token' in data.input) { assert.deepEqual(classifyCaller(data.input), data.expected, name); continue; }
    if ('toolRisk' in data.input) { assert.deepEqual(agentToolDecision(data.input), data.expected, name); continue; }
    assert.deepEqual(gatewayAuthenticationResponse(data.input), data.expected, name);
    assert.ok(validateError(data.expected.body), `${name}: body is a C10 error`);
    for (const header of data.expected.absentHeaders) assert.equal(data.expected.headers[header], undefined, `${name}: ${header} absent`);
    if (data.expected.status === 503) {
      assert.ok(!('WWW-Authenticate' in data.expected.headers), `${name}: no challenge, the client must not re-authenticate`);
      assert.match(data.expected.headers['Retry-After'], /^[1-9][0-9]?$/);
    }
  }
});

test('the audit schema ties jwks_unavailable to upstream_unavailable, the 503 of CC-124', () => {
  const validate = schemaValidator(ajv, 'audit-event.schema.json');
  const base = { ts: '2026-10-28T10:00:00.123Z', requestId: '0192d1b2-7c3a-7d4e-8f10-2a3b4c5d6e7f', component: 'gateway', componentId: 'mcp-gateway', event: 'authentication', decision: 'deny', reason: 'jwks_unavailable', outcome: 'denied' };
  assert.ok(validate({ ...base, errorCode: 'upstream_unavailable' }));
  assert.ok(!validate({ ...base, errorCode: 'unauthenticated' }));
});

test('activity-calls vectors: ActivityCall schema and aggregation of one call (CC-095)', async () => {
  const spec = await dereferenceOpenApi('gateway-admin.v1.yaml');
  const validate = ajv.compile(structuredClone(spec.components.schemas.ActivityCall));
  const vectors = listJson('test-vectors', 'activity-calls');
  assert.ok(vectors.length >= 25);
  for (const { name, data } of vectors) {
    if (data.events) {
      const row = aggregateCall(data.events, toSeconds(data.now));
      assert.deepEqual(row, data.expected, name);
      assert.ok(validate(row), `${name}: ${formatErrors(validate.errors)}`);
      const auditValidate = schemaValidator(ajv, 'audit-event.schema.json');
      for (const event of data.events) assert.ok(auditValidate(event), `${name}: input event is a valid C8 event`);
    } else {
      assert.equal(validate(data.value), data.expected.valid, `${name}: ${formatErrors(validate.errors)}`);
    }
  }
});

test('gateway key decision: which reason a token gets and whether it is 401 or 503 (CC-124)', () => {
  const vectors = listJson('test-vectors', 'gateway-authentication-decision');
  assert.ok(vectors.some((v) => v.data.expected.status === 503) && vectors.some((v) => v.data.expected.status === 401));
  for (const { name, data } of vectors) assert.deepEqual(keyDecision(data.input), data.expected, name);
});

test('activity cursor vectors: authenticated, bound to sub, 15 minutes (CC-095)', () => {
  const vectors = listJson('test-vectors', 'activity-cursor');
  assert.ok(vectors.some((v) => v.data.expected.valid) && vectors.some((v) => !v.data.expected.valid));
  for (const { name, data } of vectors) {
    const position = openCursor({ key: data.key, sub: data.input.sub, cursor: data.input.cursor, now: toSeconds(data.input.now) });
    assert.equal(position !== null, data.expected.valid, name);
    if (data.expected.valid) assert.deepEqual(position, data.expected.position, name);
  }
});

test('query rendering vectors: quoting, scope in parentheses, resolved index names (CC-160)', async () => {
  const { openSearchPattern, QueryError, renderCql, renderJql, resolveIndexArgument, resolveIndexNames } = await import('../scripts/lib/query-rendering.mjs');
  const render = { jql: renderJql, cql: renderCql, 'opensearch-pattern': ({ granted }) => openSearchPattern(granted),
    'opensearch-resolve': ({ granted, resolved }) => resolveIndexNames(granted, resolved),
    'opensearch-argument': ({ granted, argument, resolved }) => resolveIndexArgument(argument, granted, resolved) };
  const vectors = listJson('test-vectors', 'query-rendering');
  assert.ok(vectors.length >= 15);
  for (const { name, data } of vectors) {
    let actual;
    try { const out = render[data.kind](data.input); actual = data.kind === 'opensearch-argument' ? out : { query: out }; } catch (e) { if (!(e instanceof QueryError)) throw e; actual = { error: 'nothing_to_query_or_not_allowed' }; }
    assert.deepEqual(actual, data.expected, name);
  }
});

test('credential type header vectors: a difference refuses the call (CC-166)', async () => {
  const { credentialTypeCheck } = await import('../scripts/lib/credential-type-check.mjs');
  const vectors = listJson('test-vectors', 'credential-type-header');
  assert.ok(vectors.length >= 13 && vectors.some((v) => v.data.expected.decision === 'continue') && vectors.some((v) => v.data.expected.decision === 'deny'));
  for (const { name, data } of vectors) assert.deepEqual(credentialTypeCheck(data.input), data.expected, name);
});

test('endpoint filter vectors: parsing, normalization, route, visible set, call and session rules (CC-170, CC-172)', () => {
  const validQuery = schemaValidator(ajv, 'common.schema.json#/$defs/EndpointFilterQuery');
  const validError = schemaValidator(ajv, 'common.schema.json#/$defs/EndpointFilterError');
  const validTransport = schemaValidator(ajv, 'common.schema.json#/$defs/TransportLimitError');
  const vectors = listJson('test-vectors', 'endpoint-filter');
  const kinds = new Set(vectors.map((v) => v.data.kind));
  assert.deepEqual([...kinds].sort(), ['apply', 'call', 'call-state', 'error-response', 'parse', 'route', 'session', 'session-order', 'stream-open']);
  assert.ok(vectors.length >= 100);
  for (const { name, data } of vectors) {
    const { input, expected } = data;
    if (data.kind === 'parse' || data.kind === 'route') {
      let result;
      try {
        const parsed = parseFilter(input.query);
        if (data.kind === 'route') checkRoute(parsed.filter, input.routeSystem);
        result = { valid: true, canonical: parsed.canonical, ...(data.kind === 'parse' && { filter: parsed.filter }) };
      } catch (e) {
        if (!(e instanceof InvalidFilter)) throw e;
        result = { valid: false, cause: e.cause, response: { status: 400, error: 'invalid_request', reason: 'invalid_filter' } };
      }
      assert.deepEqual(result, expected, name);
      if (expected.valid && expected.canonical !== '') {
        assert.ok(validQuery(expected.canonical), `${name}: canonical form matches EndpointFilterQuery`);
        assert.equal(parseFilter(expected.canonical).canonical, expected.canonical, `${name}: canonical form is a fixed point`);
      }
    } else if (data.kind === 'apply') {
      const { filter } = parseFilter(input.query);
      assert.deepEqual(applyFilter(filter, input.tools).map((t) => t.name), expected.visible, name);
    } else if (data.kind === 'call') {
      const { filter } = parseFilter(input.query);
      assert.deepEqual({ canonical: parseFilter(input.query).canonical, ...callDecision(filter, input.tool, input.tools) }, expected, name);
    } else if (data.kind === 'call-state') {
      const { filter } = parseFilter(input.query);
      assert.deepEqual({ canonical: parseFilter(input.query).canonical, ...callDecision(filter, input.tool, input.tools, input.state) }, expected, name);
      assert.deepEqual(input.mayCall, input.tools.map((t) => t.name), `${name}: mayCall is the set of the tools, whatever the state`);
    } else if (data.kind === 'session') {
      assert.equal(sessionMatches(input.initializeQuery, input.requestQuery), expected.match, name);
    } else if (data.kind === 'session-order') {
      assert.deepEqual(sessionDecision(input), expected, name);
    } else if (data.kind === 'stream-open') {
      assert.deepEqual(streamOpenDecision(input), expected, name);
    } else {
      if (expected.statusOneOf) {
        assert.ok(validTransport(expected.body), `${name}: ${formatErrors(validTransport.errors)}`);
        assert.equal(expected.bodyHasReason, false, name);
        assert.ok(Buffer.byteLength(input.query) >= 15 * 1024, `${name}: over the transport limit`);
      } else if (expected.status === 400) {
        assert.ok(validError(expected.body), `${name}: ${formatErrors(validError.errors)}`);
        assert.throws(() => parseFilter(input.query), InvalidFilter);
      } else {
        assert.equal(gatewayAuthenticationResponse({ reason: 'missing_token', publicBaseUrl: 'https://mcp.aiwcorpo.pl', resourcePath: '/mcp' }).headers['WWW-Authenticate'], expected.headers['WWW-Authenticate'], name);
      }
    }
  }
});

test('the filter limits of CC-170 are reachable, and the tool limit is covered by the length limit', () => {
  const nameOf = (i) => `a__b${i}`;
  assert.throws(() => parseFilter(`tools=${Array.from({ length: 101 }, (_, i) => nameOf(i)).join(',')}`), (e) => e.cause === 'query_too_long');
  assert.equal(parseFilter(`exclude=${Array.from({ length: 100 }, (_, i) => `a${i}`).join(',')}`).filter.exclude.length, 100);
});

test('the audit event and the activity row carry the filter in the canonical form (CC-174)', () => {
  const validate = schemaValidator(ajv, 'audit-event.schema.json');
  const base = { ts: '2026-10-28T10:00:00.123Z', requestId: '0192d1b2-7c3a-7d4e-8f10-2a3b4c5d6e7f', component: 'gateway', componentId: 'mcp-gateway', event: 'tool_call' };
  for (const filter of ['systems=jira', 'systems=gitlab,jira&access=write&exclude=jira__delete_issue', 'tools=jira__get_issue']) {
    assert.ok(validate({ ...base, filter }), filter);
  }
  for (const filter of ['', 'systems=', 'access=maybe', 'systems=jira&&access=read', 'ACCESS=read', 'systems=jira,gitlab&tools=jira__get_issue&access=read&exclude=a&x=1',
    '&access=read', 'systems=jira&', 'tools=jira', 'tools=a__b__c', 'access=read&systems=jira', 'systems=jira&access=readx', 'exclude=jira__', 'systems=jira,']) {
    assert.ok(!validate({ ...base, filter }), filter);
  }
  assert.ok(validate({ ...base, filter: 'exclude=confluence,jira__delete_issue' }));
});

test('the filter field belongs to the gateway and to four events, and a rejected filter has none (CC-186)', () => {
  const validate = schemaValidator(ajv, 'audit-event.schema.json');
  const base = { ts: '2026-10-28T10:00:00.123Z', requestId: '0192d1b2-7c3a-7d4e-8f10-2a3b4c5d6e7f', component: 'gateway', componentId: 'mcp-gateway', event: 'tool_call', filter: 'systems=jira' };
  assert.ok(validate(base));
  for (const event of ['policy_decision', 'confirmation', 'credential_resolve']) assert.ok(validate({ ...base, event }), event);
  for (const event of ['connection_change', 'admin_change', 'authenticator']) assert.ok(!validate({ ...base, event, outcome: 'ok', reason: 'user_purged' }), event);
  assert.ok(!validate({ ...base, component: 'server', componentId: 'mcp-jira' }), 'servers do not receive the filter');
  assert.ok(!validate({ ...base, component: 'broker', componentId: 'mcp-credential-broker', event: 'credential_resolve' }), 'the broker does not receive the filter');
  assert.ok(!validate({ ...base, event: 'policy_decision', decision: 'deny', outcome: 'error', reason: 'invalid_filter' }), 'nothing valid was normalized');
  assert.ok(validate({ ...base, event: 'policy_decision', decision: 'deny', outcome: 'denied', reason: 'filter_mismatch' }));
});

test('aggregate endpoint vectors: visible list, routing and list_changed (CC-169, CC-176, CC-177)', () => {
  const vectors = listJson('test-vectors', 'endpoint-aggregate');
  assert.deepEqual([...new Set(vectors.map((v) => v.data.kind))].sort(), ['audit-throttle', 'availability', 'cursor', 'legacy-route', 'list', 'list-changed', 'list-changed-sequence', 'list-changed-stateless', 'page', 'primitive-cursor', 'primitive-list', 'routing']);
  const validateError = schemaValidator(ajv, 'tool-error.schema.json');
  for (const { name, data } of vectors) {
    if (data.kind === 'list') {
      assert.deepEqual(visibleTools(data.input.servers).map((t) => t.name), data.expected.visible, name);
    } else if (data.kind === 'primitive-list') {
      const visible = listedNames(parseFilter(data.input.query).filter, visibleEntries(data.input.kind, data.input.servers));
      assert.deepEqual({ visible }, data.expected, name);
    } else if (data.kind === 'primitive-cursor') {
      const iat = Date.parse('2026-10-31T10:00:00Z') / 1000;
      const cursor = issueCursor({ sub: 'user-a', canonicalFilter: '', afterName: 'servicedesk__doc_001', iat, kind: data.input.issuedKind });
      const result = readCursor(cursor, { sub: 'user-a', canonicalFilter: '', now: iat + 60, kind: data.input.presentedKind });
      assert.deepEqual(result.error ? { valid: false, error: result.error } : { valid: true }, data.expected, name);
      assert.equal(data.expected.valid, data.input.issuedKind === data.input.presentedKind, `${name}: only a cursor of the same list is valid`);
    } else if (data.kind === 'routing') {
      assert.deepEqual(routeCall(data.input.name, data.input.knownSystems), data.expected, name);
    } else if (data.kind === 'audit-throttle') {
      const { events, ...options } = data.input;
      const result = auditThrottle(events, options);
      assert.deepEqual(result, data.expected, name);
      assert.ok(result.decisions.every((d) => d.rejected), `${name}: the refusal itself is never throttled`);
      const left = result.decisions.filter((d) => !d.audited).length;
      assert.equal(result.summaries.reduce((n, x) => n + x.suppressedCount, 0), left, `${name}: every event left out is in a summary`);
      assert.ok(result.summaries.every((x) => x.suppressedTargets >= 1 && x.suppressedTargets <= x.suppressedCount), `${name}: suppressedTargets (CC-195)`);
    } else if (data.kind === 'availability') {
      assert.equal(serverAvailable(data.input.read, data.input.timeoutMs), data.expected.available, name);
    } else if (data.kind === 'page') {
      assert.deepEqual(page(data.input.tools, data.input.afterName, data.input.pageSize), data.expected, name);
    } else if (data.kind === 'cursor') {
      const { issuedFor, presentedBy, mutation, afterSeconds } = data.input;
      const iat = Date.parse('2026-10-31T10:00:00Z') / 1000;
      let cursor = issueCursor({ sub: issuedFor.sub, canonicalFilter: parseFilter(issuedFor.query).canonical, afterName: 'jira__get_issue', iat });
      if (mutation === 'tampered') cursor = `${cursor.slice(0, -2)}${cursor.endsWith('AA') ? 'BB' : 'AA'}`;
      if (mutation === 'malformed') cursor = 'not-a-cursor';
      if (mutation === 'not-a-string') cursor = 42;
      if (mutation === 'empty-string') cursor = '';
      if (mutation === 'null') cursor = null;
      const result = readCursor(cursor, { sub: presentedBy.sub, canonicalFilter: parseFilter(presentedBy.query).canonical, now: iat + afterSeconds });
      assert.deepEqual(result.error ? { valid: false, error: result.error } : { valid: true }, data.expected, name);
    } else if (data.kind === 'list-changed-sequence') {
      assert.deepEqual({ notifyAt: listChangedSequence(parseFilter(data.input.query).filter, data.input.snapshots, data.input.windowSeconds) }, data.expected, name);
      assert.ok(data.expected.notifyAt.every((t, i, all) => i === 0 || t - all[i - 1] >= data.input.windowSeconds), `${name}: at most one notification per window`);
    } else if (data.kind === 'list-changed-stateless') {
      const { query, ...rest } = data.input;
      assert.deepEqual({ notifyAt: listChangedStateless(parseFilter(query).filter, rest) }, data.expected, name);
    } else if (data.kind === 'list-changed') {
      assert.equal(listChangedNotification(parseFilter(data.input.query).filter, data.input.before, data.input.after, data.primitives === true), data.expected.notify, name);
    } else {
      assert.equal(data.expected.status, 404, name);
      assert.ok(validateError(data.expected.body), `${name}: ${formatErrors(validateError.errors)}`);
      assert.equal(data.expected.audit, null, `${name}: no audit event for a route that does not exist`);
    }
  }
});

test('mcp-endpoint vectors: the BFF answer for a filter (CC-175)', async () => {
  const spec = await dereferenceOpenApi('portal-bff.v1.yaml');
  const validateOk = ajv.compile(structuredClone(spec.components.schemas.McpEndpoint));
  const validateInvalid = ajv.compile(structuredClone(spec.components.schemas.InvalidFilter));
  const vectors = listJson('test-vectors', 'mcp-endpoint').filter((v) => v.data.kind === undefined);
  assert.ok(vectors.some((v) => v.data.expected.status === 200) && vectors.some((v) => v.data.expected.status === 400));
  for (const { name, data } of vectors) {
    if (data.input.httpQuery !== undefined) assert.equal(composeQuery(new URLSearchParams(data.input.httpQuery)), data.input.rawQuery, `${name}: rawQuery is what the BFF composes`);
    assert.deepEqual(mcpEndpoint(data.input), data.expected, name);
    const validate = data.expected.status === 200 ? validateOk : validateInvalid;
    assert.ok(validate(data.expected.body), `${name}: ${formatErrors(validate.errors)}`);
  }
});

test('the examples of getMcpEndpoint equal what the reference builds for their address', async () => {
  const spec = await dereferenceOpenApi('portal-bff.v1.yaml');
  const examples = spec.paths['/api/v1/me/mcp-endpoint'].get.responses['200'].content['application/json'].examples;
  for (const [name, { value }] of Object.entries(examples)) {
    const query = value.url.includes('?') ? value.url.split('?')[1] : '';
    const built = mcpEndpoint({ publicBaseUrl: 'https://mcp.aiwcorpo.pl', rawQuery: query, catalog: [] }).body;
    assert.equal(value.url, built.url, name);
    assert.deepEqual(value.clientConfigs, built.clientConfigs, name);
    assert.equal(value.filter, built.filter, name);
  }
});

test('oauth-metadata vectors: the document of the protected resource ignores the query (CC-171, CC-187)', () => {
  const vectors = listJson('test-vectors', 'oauth-metadata');
  assert.ok(vectors.length >= 6 && vectors.some((v) => v.data.expected.status === 404) && vectors.some((v) => v.data.input.requestQuery !== ''));
  for (const { name, data } of vectors) {
    assert.deepEqual(protectedResourceMetadata(data.input), data.expected, name);
    if (data.expected.status === 200) assert.ok(!data.expected.document.resource.includes('?'), `${name}: resource has no query`);
  }
});

test('internal JWT claims vs and vsc no longer exist (CC-173)', () => {
  const claims = readJson('test-vectors', 'jwt', 'valid.json').claims;
  const validate = schemaValidator(ajv, 'internal-jwt.schema.json');
  assert.ok(validate(claims), formatErrors(validate.errors));
  for (const extra of [{ vs: 'team-a-dev' }, { vsc: { jiraProjects: ['ABC'] } }, { vs: 'team-a-dev', vsc: {} }]) {
    assert.ok(!validate({ ...claims, ...extra }), JSON.stringify(extra));
  }
});

test('the Cedar schema has neither virtualServer nor vsScopes (CC-173)', () => {
  const code = readFileSync(path('cedar', 'mcp.cedarschema'), 'utf8').split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
  assert.ok(!/virtualServer|vsScopes|VsScopes/.test(code));
});

test('kill-switch vectors: a switched tool is refused, hidden and stays off until its own lift (CC-194)', () => {
  const vectors = listJson('test-vectors', 'kill-switch');
  assert.ok(vectors.length >= 12);
  for (const { name, data } of vectors) {
    const decide = { undefined: killSwitchDecision, 'primitive-switch': primitiveSwitchDecision, 'agent-switch': agentSwitchDecision }[data.kind];
    assert.ok(decide, `${name}: unknown kind ${data.kind}`);
    assert.deepEqual(decide(data.input), data.expected, name);
  }
  const byName = Object.fromEntries(vectors.map((v) => [v.name, v.data.expected]));
  assert.equal(byName['call-switched-tool.json'].auditReason, 'kill_switch');
  assert.equal(byName['call-switched-tool.json'].errorCode, 'tool_disabled');
  assert.equal(byName['store-unreadable-call.json'].allowed, false, 'fail-closed');
});

test('the balancer answer after the failure of an instance has the fixed text (CC-204)', () => {
  const validate = schemaValidator(ajv, 'common.schema.json#/$defs/BalancerError');
  const vectors = listJson('test-vectors', 'balancer-errors');
  assert.ok(vectors.length >= 1);
  for (const { name, data } of vectors) {
    if (data.expected.balancerTriesNextInstance) {
      assert.equal(data.expected.nonIdempotentRetry, false, `${name}: a request that was sent is never repeated (no non_idempotent)`);
      continue;
    }
    assert.ok(validate(data.expected.body), `${name}: ${formatErrors(validate.errors)}`);
    assert.ok([502, 504].includes(data.expected.status), name);
    assert.equal(data.expected.body.error, data.expected.status === 502 ? 'bad_gateway' : 'gateway_timeout', name);
    assert.equal(data.expected.balancerRepeatsRequest, false, name);
  }
  assert.ok(!validate({ error: 'bad_gateway', message: 'The request was not processed.' }), 'the text is a constant');
});

test('claims of the IdP token that no longer exist are ignored, not copied (CC-201)', () => {
  const vectors = listJson('test-vectors', 'idp-token-claims');
  assert.ok(vectors.some((v) => v.data.expected.ignoredClaims.includes('vs')));
  for (const { name, data } of vectors) assert.deepEqual(idpTokenClaimsDecision(data.input), data.expected, name);
  const validate = schemaValidator(ajv, 'internal-jwt.schema.json');
  const internal = readJson('test-vectors', 'jwt', 'valid.json').claims;
  assert.ok(!validate({ ...internal, vs: 'team-a-dev' }), 'the internal JWT refuses what the IdP token may carry');
});

test('an adapter manifest has no risk and no action, and its hash does not cover them (CC-193)', () => {
  const validate = schemaValidator(ajv, 'server-manifest.schema.json');
  const vectors = listJson('test-vectors', 'manifests').filter((v) => v.name.includes('adapter'));
  assert.ok(vectors.length >= 5);
  for (const { name, data } of vectors) {
    const ok = validate(data.manifest);
    const violations = ok ? manifestRuleViolations(data.manifest) : ['schema'];
    if (data.expected.valid) assert.deepEqual(violations, [], `${name}: ${formatErrors(validate.errors)}`);
    else assert.ok(violations.includes(data.expected.rule), `${name}: ${violations}`);
  }
});

test('pulled manifests: mode, source and what stays pending, nothing approved by a pull (CC-193, CC-206, CC-249)', () => {
  const vectors = listJson('test-vectors', 'adapter-registry');
  assert.ok(vectors.length >= 8);
  for (const { name, data } of vectors) {
    if ('entry' in data.input) { assert.deepEqual(approvePrimitiveDecision(data.input), data.expected, name); continue; }
    assert.deepEqual(manifestPullDecision(data.input), data.expected, name);
    if (data.expected.stored !== false) assert.deepEqual(data.expected.approvedByPull, [], `${name}: nothing is approved by a pull`);
  }
});

test('approval with a classification of an adapter tool (CC-193, CC-206)', () => {
  const vectors = listJson('test-vectors', 'registry-approval');
  const reasons = new Set(vectors.map((v) => v.data.expected?.reason).filter(Boolean));
  assert.deepEqual([...reasons].sort(), ['classification_inconsistent', 'classification_not_allowed', 'classification_required', 'risk_lowered']);
  // The vectors of foreign tools (serverKind, freshMfa, the floor) are run by test/connector-vectors.test.mjs.
  for (const { name, data } of vectors.filter((v) => v.data.input.entry?.serverKind === undefined && v.data.input.freshMfa === undefined && v.data.input.approvedRisks === undefined && v.data.input.serverKind === undefined)) {
    if (data.input.entry?.hashMatches !== undefined) { assert.deepEqual(approvePrimitiveDecision(data.input), data.expected, name); continue; }
    if (typeof data.input.submitted === 'string' || data.input.submitted === null) { assert.deepEqual(pullPrimitiveDecision(data.input), data.expected, name); continue; }
    assert.deepEqual('entry' in data.input ? approveDecision(data.input) : 'submitted' in data.input ? pullDecision(data.input) : adapterToolState(data.input), data.expected, name);
  }
});

test('the hash of an adapter entry never covers risk and action, also when the entry carries the classification (CC-206)', () => {
  const manifest = readJson('test-vectors', 'manifests', 'valid-adapter.json').manifest;
  for (const tool of manifest.tools) {
    assert.equal(manifestEntryHash(manifest, { ...tool, risk: 'UPDATE', action: 'update' }), tool.definitionHash, tool.name);
  }
  const starter = readJson('test-vectors', 'manifests', 'valid-jira.json').manifest;
  assert.notEqual(manifestEntryHash(starter, { ...starter.tools[0], risk: 'DESTRUCTIVE' }), starter.tools[0].definitionHash, 'a starter entry hashes its risk');
});

test('resource-uri vectors: RFC 6570 level 1 matching with one decoding and byte equality of the expansion (CC-259)', () => {
  const vectors = listJson('test-vectors', 'resource-uri').filter((v) => v.data.kind !== 'adapter-value');
  assert.ok(vectors.length >= 20 && vectors.some((v) => v.data.expected.match === true) && vectors.some((v) => v.data.expected.match === false));
  for (const { name, data } of vectors) {
    if (data.kind === 'template') {
      const { template, variables, uri } = data.input;
      const { reason, ...actual } = matchTemplate(template, variables, uri);
      assert.deepEqual(actual, data.expected, name);
    } else {
      assert.deepEqual(resolveUri({ resources: data.input.resources, templates: data.input.templates }, data.input.uri), data.expected, name);
    }
  }
  const validate = schemaValidator(ajv, 'common.schema.json#/$defs/ResourceUri');
  for (const uri of ['servicedesk://ticket/SD-1042', 'gitlab://project/grp%2Fapp/blob/main/f', 'legacydb+ftp://host/f']) assert.ok(validate(uri), uri);
  for (const uri of ['Servicedesk://x', 'servicedesk://', 'servicedesk:/x', 'a://x', 'servicedesk://x y', `servicedesk://${'a'.repeat(2001)}`]) assert.ok(!validate(uri), uri);
});

test('prompt-render vectors: the gateway renders prompts/get from the manifest (CC-259)', () => {
  const vectors = listJson('test-vectors', 'prompt-render');
  assert.ok(vectors.length >= 15);
  const errors = new Set();
  for (const { name, data } of vectors) {
    const actual = renderPrompt({ prompt: data.input.prompt, typePatterns: data.input.typePatterns, args: data.input.arguments, era: data.input.era, requestedName: data.input.requestedName });
    if (data.expected.error) assert.equal(data.expected.error.data.name, data.input.requestedName, `${name}: data.name is the requested name`);
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), data.expected, name);
    if (data.expected.error) errors.add(JSON.stringify(data.expected.error));
    else assert.ok(!JSON.stringify(data.expected.result).includes('{{'), `${name}: no placeholder is left`);
  }
  assert.equal(errors.size, 1, 'every refusal is the same bytes');
  const literal = vectors.find((v) => v.name === 'dollar-sign-is-a-character.json').data.expected.result.messages[2].content.text;
  assert.equal(literal, 'Remark: <note>costs $& more</note>');
});

test('resources and prompts endpoint vectors: methods, eras, order of checks, one answer for every refusal (CC-259)', () => {
  const vectors = listJson('test-vectors', 'mcp-endpoint').filter((v) => v.data.kind !== undefined);
  assert.ok(vectors.length >= 50);
  const refusals = new Map();
  for (const { name, data } of vectors) {
    const { kind, input, expected } = data;
    const actual = {
      read: () => readDecision(input),
      'prompt-get': () => promptGetDecision(input),
      capabilities: () => capabilities(input.era),
      'result-fields': () => resultFields(input.method, input.era),
      method: () => methodAnswer(input.method, input.era),
      links: () => filterLinkBlocks(input),
      'rate-limited': () => rateLimitedAnswer(input.retryAfterSeconds),
    }[kind]();
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, name);
    if (kind === 'read' && expected.error?.code === -32602) {
      refusals.set(name, JSON.stringify({ ...expected.error, data: { uri: 'x' } }));
      assert.deepEqual(expected.error.data, { uri: input.uri }, name);
    }
    if (kind === 'capabilities') assert.ok(!('completions' in expected.capabilities) && expected.capabilities.resources.subscribe === false, name);
  }
  assert.ok(refusals.size >= 9);
  assert.equal(new Set(refusals.values()).size, 1, 'the same bytes for an unknown uri, a refusal, a disabled entry, a filter and a switch');
  const byName = Object.fromEntries(vectors.map((v) => [v.name, v.data.expected]));
  assert.equal(byName['resources-read-modern-header-mismatch.json'].error.code, -32020);
  assert.equal(byName['resources-read-legacy-ignores-header.json'].outcome, 'ok');
  assert.deepEqual(byName['resources-fields-prompts-get-modern.json'], { resultType: 'complete' });
  assert.deepEqual(byName['resources-fields-resources-read-legacy.json'], {});
  assert.equal(byName['resources-method-completion-complete-modern.json'].httpStatus, 404);
  assert.equal(byName['resources-method-completion-complete-legacy.json'].httpStatus, 200);
});

test('the filter leaves resources and prompts by systems, exclude and access, and tools= hides them (CC-259)', () => {
  const entries = [{ system: 'jira', name: 'a' }, { system: 'servicedesk', name: 'b' }];
  const names = (query) => applyPrimitiveFilter(parseFilter(query).filter, entries).map((e) => e.system);
  assert.deepEqual(names(''), ['jira', 'servicedesk']);
  assert.deepEqual(names('tools=jira__get_issue'), []);
  assert.deepEqual(names('access=write'), []);
  assert.deepEqual(names('access=read'), ['jira', 'servicedesk']);
  assert.deepEqual(names('systems=jira'), ['jira']);
  assert.deepEqual(names('exclude=jira'), ['servicedesk']);
  assert.deepEqual(names('exclude=jira__get_issue'), ['jira', 'servicedesk']);
});

test('broker eligibility vectors: what the broker answers for an agent and a delegated principal (CC-261)', () => {
  const vectors = listJson('test-vectors', 'broker-eligibility');
  assert.ok(vectors.length >= 12);
  for (const { name, data } of vectors) {
    const actual = 'operation' in data.input ? brokerEligibility(data.input) : agentsAllowedWrite(data.input);
    assert.deepEqual(actual, data.expected, name);
    if (data.expected.error === 'principal_not_eligible') assert.equal(data.expected.status, 403, name);
  }
});

test('agent registry vectors: validation, owner view and the lists of the policy data (CC-266)', () => {
  const vectors = listJson('test-vectors', 'agent-clients');
  assert.ok(vectors.length >= 8);
  for (const { name, data } of vectors) {
    const actual = 'owner' in data.input || 'agents' in data.input ? listAgentsDecision(data.input) : agentWriteDecision(data.input);
    assert.deepEqual(actual, data.expected, name);
  }
});

test('ids of agents, resources and prompts in common.schema.json (CC-258, CC-266)', () => {
  const agent = schemaValidator(ajv, 'common.schema.json#/$defs/AgentClientId');
  for (const ok of ['agent-reports', 'agent-a1-b2']) assert.ok(agent(ok), ok);
  for (const bad of ['reports', 'agent-', 'agent-Reports', 'agent--x', 'agent-x_y', `agent-${'a'.repeat(60)}`]) assert.ok(!agent(bad), bad);
  const prompt = schemaValidator(ajv, 'common.schema.json#/$defs/QualifiedPromptName');
  assert.ok(prompt('servicedesk__summarize_ticket'));
  assert.ok(!prompt('summarize_ticket') && !prompt('gateway__x'));
  const resource = schemaValidator(ajv, 'common.schema.json#/$defs/ResourceUri');
  assert.ok(resource('servicedesk://ticket/T-1') && resource('jira+rest://x'));
  assert.ok(!resource('Servicedesk://x') && !resource('servicedesk://') && !resource('servicedesk://a\nb'));
});
