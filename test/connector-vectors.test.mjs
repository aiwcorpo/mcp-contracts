// Vectors of the connection options of a server: each directory is run through its reference function in scripts/lib. The gateway and
// the starter must reproduce the same answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listJson } from '../scripts/lib/contracts.mjs';
import { requestHeaders, wellKnownUrl } from '../scripts/lib/server-links.mjs';
import { headerNameDecision } from '../scripts/lib/header-name.mjs';
import { boundSecretDecision } from '../scripts/lib/bound-secret.mjs';
import { cacheDecision, fetchGate, fetchPlan, on401, tokenResponseDecision } from '../scripts/lib/intermediary-token.mjs';
import { connectionOptionsView, createServerDecision } from '../scripts/lib/server-connection.mjs';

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

test('header-name vectors: the rule for the names that jwtHeader accepts', () => {
  const vectors = run('header-name', (i) => headerNameDecision(i.name, i.use));
  assert.ok(vectors.some((v) => v.data.expected.allowed) && vectors.some((v) => !v.data.expected.allowed));
});

test('bound-secret vectors: a secret goes only where the operator bound it', () => {
  const vectors = run('bound-secret', boundSecretDecision);
  const reasons = new Set(vectors.map((v) => v.data.expected.reason).filter(Boolean));
  for (const reason of ['intermediary_secret_missing', 'intermediary_secret_invalid', 'intermediary_secret_unbound', 'intermediary_requires_tls', 'jwt_header_conflict']) assert.ok(reasons.has(reason), reason);
});

test('intermediary-token vectors: response, cache, single flight, 401 and the gate of the fetch', () => {
  run('intermediary-token', { response: tokenResponseDecision, cache: cacheDecision, plan: fetchPlan, on401: on401, gate: fetchGate });
});

test('server-connection vectors of the connection options: createServer, the manifestReason of a failed rule, view', () => {
  const table = { createServer: createServerDecision, connectionOptionsView };
  for (const { name, data } of listJson('test-vectors', 'server-connection').filter((v) => table[v.data.kind] !== undefined)) {
    assert.deepEqual(json(table[data.kind](data.input[data.kind])), data.expected, name);
  }
});
