// Vectors of package 3: each directory is run through its reference function in scripts/lib. The gateway, the connector, the broker and
// the starter must reproduce the same answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listJson } from '../scripts/lib/contracts.mjs';
import { requestHeaders, wellKnownUrl } from '../scripts/lib/server-links.mjs';
import { headerNameDecision } from '../scripts/lib/header-name.mjs';
import { boundSecretDecision } from '../scripts/lib/bound-secret.mjs';
import { cacheDecision, fetchGate, fetchPlan, on401, tokenResponseDecision } from '../scripts/lib/intermediary-token.mjs';
import { renderHeader, templateDecision } from '../scripts/lib/header-template.mjs';
import { systemDecision } from '../scripts/lib/broker-systems.mjs';
import { exchangeRequestForm } from '../scripts/lib/token-exchange.mjs';
import { annotationsFor, riskHint } from '../scripts/lib/risk-hint.mjs';
import { buildForeignPromptResult } from '../scripts/lib/foreign-prompt.mjs';
import { catalogEntries } from '../scripts/lib/foreign-catalog.mjs';
import { ackOutcome, bodyCheck, configMissingRetry, configReplacement, deleteDecision, discoveryDecision, foreignObservation, foreignStatusReaction, receiverAnswer, truncateCertificate, ttlState } from '../scripts/lib/connector-config.mjs';
import { foreignRequestHeaders, listPagingDecision, redirectDecision, serverRequestReply } from '../scripts/lib/connector-foreign.mjs';
import { admit, budgetDecision } from '../scripts/lib/connector-limits.mjs';
import { noneAgentsAllowedChange, noneModeDecision } from '../scripts/lib/foreign-eligibility.mjs';
import { adoptDecision, connectionApprovalForeign, foreignAddDecision, foreignOpDecision, foreignPatchDecision, startupDecision } from '../scripts/lib/foreign-server.mjs';
import { adapterVariableDecision } from '../scripts/lib/resource-uri.mjs';
import { connectionOptionsView, createServerDecision, deriveCredentialFromManifest, emissionDecision } from '../scripts/lib/server-connection.mjs';
import { foreignFloor, approveDecision, adapterToolState } from '../scripts/lib/registry-approval.mjs';

const json = (value) => JSON.parse(JSON.stringify(value));
const run = (dir, table) => {
  const vectors = listJson('test-vectors', dir);
  assert.ok(vectors.length > 0, `${dir} has vectors`);
  for (const { name, data } of vectors) {
    const kind = data.kind;
    const fn = typeof table === 'function' ? table : table[kind];
    assert.ok(fn, `${dir}/${name}: unknown kind ${kind}`);
    assert.deepEqual(json(fn(data.input)), data.expected, `${dir}/${name}`);
  }
  return vectors;
};

test('server-links vectors: the well-known address under the path and the headers of a request', () => {
  const vectors = run('server-links', {
    'well-known': (i) => wellKnownUrl(i.internalUrl, i.location, i.name),
    headers: requestHeaders,
  });
  const refusals = vectors.filter((v) => v.data.expected.refused !== undefined).map((v) => v.data.expected.refused);
  assert.ok(refusals.length >= 7 && refusals.every((r) => r === 'internal_url_path_invalid'));
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'headers')) {
    assert.ok(!Object.values(data.expected.headers).some((v) => v === 'Bearer <internal-jwt>') || (data.input.jwtHeader ?? 'Authorization').toLowerCase() === 'authorization', `${name}: the internal JWT is in Authorization only by default`);
  }
});

test('header-name vectors: one rule for jwtHeader, the header of a foreign server and discovery', () => {
  const vectors = run('header-name', (i) => headerNameDecision(i.name, i.use));
  assert.ok(vectors.some((v) => v.data.expected.allowed) && vectors.some((v) => !v.data.expected.allowed));
});

test('bound-secret vectors: a secret goes only where the operator bound it', () => {
  const vectors = run('bound-secret', boundSecretDecision);
  const reasons = new Set(vectors.map((v) => v.data.expected.reason).filter(Boolean));
  for (const reason of ['intermediary_secret_missing', 'intermediary_secret_invalid', 'intermediary_secret_unbound', 'intermediary_requires_tls', 'jwt_header_conflict', 'discovery_secret_unbound']) assert.ok(reasons.has(reason), reason);
});

test('intermediary-token vectors: response, cache, single flight, 401 and the gate of the fetch', () => {
  run('intermediary-token', { response: tokenResponseDecision, cache: cacheDecision, plan: fetchPlan, on401: on401, gate: fetchGate });
});

test('header-template vectors: the template of the header of a foreign server', () => {
  const vectors = run('header-template', { template: (i) => templateDecision(i.template), render: renderHeader });
  assert.ok(vectors.some((v) => v.data.kind === 'template' && v.data.expected.valid) && vectors.some((v) => v.data.kind === 'template' && !v.data.expected.valid));
});

test('broker-systems and token-exchange-request vectors', () => {
  run('broker-systems', systemDecision);
  run('token-exchange-request', exchangeRequestForm);
});

test('risk-hint vectors: one rule for the connector and the gateway', () => {
  const vectors = run('risk-hint', (i) => ({ riskHint: riskHint(i.annotations, i.name), annotations: annotationsFor(riskHint(i.annotations, i.name)) }));
  for (const { name, data } of vectors) assert.equal(riskHint(data.expected.annotations, data.input.name), data.expected.riskHint, `${name}: the annotations written give the same hint`);
});

test('foreign-prompt vectors: text only, role user, marked as untrusted', () => {
  const vectors = run('foreign-prompt', buildForeignPromptResult);
  const reasons = new Set(vectors.map((v) => v.data.expected.reason).filter(Boolean));
  for (const reason of ['prompt_content_not_text', 'result_too_large', 'result_invalid']) assert.ok(reasons.has(reason), reason);
});

test('foreign-catalog vectors: an entry that would break a rule of the manifest is left out', () => {
  run('foreign-catalog', catalogEntries);
});

test('connector-config vectors: replacement, tombstone, term, answers of the connector', () => {
  run('connector-config', {
    replacement: configReplacement, bodyCheck, delete: deleteDecision, ttl: ttlState, observation: foreignObservation, ackOutcome, reaction: foreignStatusReaction,
    receiver: receiverAnswer, discovery: discoveryDecision,
    truncate: ({ certificate }) => { const t = truncateCertificate(certificate); return { subjectLength: t.subject.length, sans: [t.sans[0], t.sans[1].length] }; },
  });
});

test('config-missing vectors: one push and one retry, new session, new jti', () => {
  const vectors = run('config-missing', configMissingRetry);
  assert.ok(vectors.length >= 15);
});

test('connector-foreign vectors and connector-limits vectors', () => {
  run('connector-foreign', { headers: foreignRequestHeaders, redirect: ({ status }) => redirectDecision(status), paging: listPagingDecision, serverRequest: serverRequestReply });
  run('connector-limits', { admit, budget: budgetDecision });
});

test('foreign-eligibility vectors: agents at a server without a credential', () => {
  run('foreign-eligibility', { decision: noneModeDecision, change: noneAgentsAllowedChange });
});

test('foreign-server vectors: add, patch, update, delete, refresh, view, approval and adoption', () => {
  const vectors = run('foreign-server', {
    add: foreignAddDecision, patch: foreignPatchDecision, op: foreignOpDecision, startup: startupDecision, approve: connectionApprovalForeign, adopt: adoptDecision,
  });
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'add' && v.data.expected.status === 422 && v.data.expected.connectorCalls.length > 0)) {
    assert.equal(data.expected.rowStored, false, `${name}: nothing stays after a refusal`);
    assert.equal(data.expected.connectorCalls.at(-1), 'DELETE config', `${name}: the connector gets DELETE of the configuration`);
  }
});

test('resource-uri vectors of adapter variables: the run-time value check', () => {
  const vectors = listJson('test-vectors', 'resource-uri').filter((v) => v.data.kind === 'adapter-value');
  assert.ok(vectors.length >= 15);
  for (const { name, data } of vectors) assert.deepEqual(adapterVariableDecision(data.input), data.expected, name);
  assert.ok(vectors.some((v) => v.data.expected.reason === 'decoding_not_converging'));
});

test('server-connection vectors of package 3: createServer options, derived credential, view, emission', () => {
  const table = { createServer: createServerDecision, deriveCredential: deriveCredentialFromManifest, connectionOptionsView, emission: emissionDecision };
  for (const { name, data } of listJson('test-vectors', 'server-connection').filter((v) => table[v.data.kind] !== undefined)) {
    assert.deepEqual(json(table[data.kind](data.input[data.kind])), data.expected, name);
  }
});

test('registry-approval vectors of foreign tools: classification, floor, state', () => {
  const vectors = listJson('test-vectors', 'registry-approval');
  for (const { name, data } of vectors) {
    if (data.input.entry?.serverKind !== undefined || data.input.freshMfa !== undefined) assert.deepEqual(approveDecision(data.input), data.expected, name);
    else if (data.input.approvedRisks !== undefined) assert.deepEqual(foreignFloor(data.input), data.expected, name);
    else if (data.input.serverKind === 'foreign') assert.deepEqual(adapterToolState(data.input), data.expected, name);
  }
  assert.ok(vectors.some((v) => v.name === 'adapter-update-accepted-foreign.json'));
  assert.ok(!vectors.some((v) => v.name === 'adapter-update-refused.json'), 'the foreign classification rules replaced the vector of the READ_ONLY-only rule');
});
