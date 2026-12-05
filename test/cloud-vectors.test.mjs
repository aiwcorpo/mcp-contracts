import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listJson } from '../scripts/lib/contracts.mjs';
import { connectionConfigHeader, connectionConfigRead, connectionValuesDecision, hubSystemDecision, resolvedConnection } from '../scripts/lib/hub-connection.mjs';
import { alwaysConfirmDecision, confirmationRequired, installationPolicy, userLevelDecision } from '../scripts/lib/confirmation-level.mjs';
import { clampStoredSettings, securitySettingsView, securitySettingsWriteDecision, freshMfaDecision, operatorBounds } from '../scripts/lib/security-settings.mjs';
import { descriptionChangeDecision } from '../scripts/lib/description-change.mjs';
import { foreignListEntry } from '../scripts/lib/registry-approval.mjs';
import { implicitGroups, implicitGroupsConfigDecision } from '../scripts/lib/implicit-groups.mjs';
import { inputSchemaViolations } from '../scripts/lib/manifest-rules.mjs';
import { flattenForeignSchema } from '../scripts/lib/foreign-catalog.mjs';
import { appliedScopeTypeGrants, scopeTypeGrantsWriteDecision } from '../scripts/lib/scope-type-grants.mjs';

const json = (value) => JSON.parse(JSON.stringify(value));
const run = (dir, table) => {
  const vectors = listJson('test-vectors', dir);
  assert.ok(vectors.length > 0, `${dir} has vectors`);
  for (const { name, data } of vectors) {
    const fn = typeof table === 'function' ? table : table[data.kind ?? 'default'];
    assert.ok(fn, `${dir}/${name}: unknown kind ${data.kind}`);
    assert.deepEqual(json(fn(data.input)), data.expected, `${dir}/${name}`);
  }
  return vectors;
};

test('hub-systems vectors: the adapter hub, the OAuth profile and the connection parameters of a system', () => {
  const vectors = run('hub-systems', hubSystemDecision);
  const reasons = new Set(vectors.map((v) => v.data.expected.reason).filter(Boolean));
  for (const reason of ['credential_type_not_supported_by_adapter', 'whoami_required', 'oauth_profile_invalid', 'connection_param_invalid', 'oauth_required']) {
    assert.ok(reasons.has(reason), reason);
  }
});

test('hub-connection-values vectors: values of a connection and what resolve forwards', () => {
  run('hub-connection-values', { default: connectionValuesDecision, resolved: resolvedConnection });
});

test('hub-connection-values resolved vectors never forward a client id', () => {
  for (const { name, data } of listJson('test-vectors', 'hub-connection-values').filter((v) => v.data.kind === 'resolved')) {
    for (const [param, spec] of Object.entries(data.input.declared)) {
      if (spec.kind === 'client-id') assert.ok(!(param in (data.expected.connection ?? {})), `${name}: ${param} stays in the broker`);
    }
  }
});

test('connection-config-header vectors: only the resolve of the broker sets the header', () => {
  const vectors = run('connection-config-header', { emit: connectionConfigHeader, read: connectionConfigRead });
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'emit' && v.data.input.incoming)) {
    assert.notEqual(data.expected.header, data.input.incoming['X-MCP-Connection-Config'], `${name}: the client value is never used`);
  }
});

test('confirmation-level vectors: floor, default and a choice of the user that only raises', () => {
  run('confirmation-level', { policy: installationPolicy, call: confirmationRequired, choice: userLevelDecision, mark: alwaysConfirmDecision });
});

test('implicit-groups vectors: only mcp-<system>-<risk> of registered systems', () => {
  const vectors = run('implicit-groups', { groups: implicitGroups, config: implicitGroupsConfigDecision });
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'groups')) {
    for (const group of data.expected.implicit ?? []) {
      assert.match(group, /^mcp-[a-z0-9]+-(read|write|destructive)$/, name);
      assert.notEqual(group, 'mcp-platform-admin', name);
    }
  }
});

test('implicit-groups vectors: an agent or a delegated call never gets implicit groups', () => {
  for (const { name, data } of listJson('test-vectors', 'implicit-groups').filter((v) => v.data.kind === 'groups' && v.data.input.principalType !== 'user')) {
    assert.deepEqual(data.expected.implicit, [], name);
  }
});

test('foreign-schema-flatten vectors: the flattening of adapter 2.x that keeps definitionHash', () => {
  run('foreign-schema-flatten', (input) => flattenForeignSchema(input.schema));
});

test('scope-type-grants vectors: the write of the document and what the gateway applies', () => {
  const vectors = run('scope-type-grants', { write: scopeTypeGrantsWriteDecision, applied: appliedScopeTypeGrants });
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'applied' && v.data.input.profile !== 'cloud')) {
    assert.deepEqual(data.expected.scopeTypeGrants, [], name);
  }
});

test('the input schema rule allows bounded maps and unions and nothing wider', () => {
  const string = { type: 'string', maxLength: 8 };
  const root = (property) => ({ type: 'object', properties: { p: property }, additionalProperties: false });
  assert.deepEqual(inputSchemaViolations(root({ anyOf: [string, { type: 'null' }] })), []);
  assert.deepEqual(inputSchemaViolations(root({ type: 'object', additionalProperties: string, maxProperties: 4, propertyNames: { type: 'string', maxLength: 8 } })), []);
  assert.deepEqual(inputSchemaViolations(root({ type: 'object', additionalProperties: string, maxProperties: 4 })), ['input-schema-closed']);
  assert.deepEqual(inputSchemaViolations(root({ oneOf: [string] })), ['input-schema-no-combinators']);
  assert.deepEqual(inputSchemaViolations(root({ type: 'null' })), ['input-schema-bounded']);
  assert.deepEqual(inputSchemaViolations({ anyOf: [root(string), root(string)] }), ['input-schema-closed']);
  assert.deepEqual(inputSchemaViolations(root({ anyOf: [root({ anyOf: [string, { type: 'null' }] }), { type: 'null' }] })), ['input-schema-no-combinators']);
  assert.deepEqual(inputSchemaViolations(root({ type: 'object', additionalProperties: string, maxProperties: 4, propertyNames: { type: 'string', maxLength: 8, pattern: '^(a+)+$' } })), ['input-schema-bounded']);
});

test('security-settings vectors: bounds, what a reader sees, a write and the freshness window', () => {
  const vectors = run('security-settings', { view: securitySettingsView, write: securitySettingsWriteDecision, bounds: operatorBounds, fresh: freshMfaDecision, clamp: clampStoredSettings });
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'write' && v.data.expected.status === 200 && v.data.expected.changed)) {
    assert.deepEqual(Object.keys(data.expected.audit.settingsBefore), Object.keys(data.expected.audit.settingsAfter), name);
  }
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'clamp' && v.data.expected.changed)) {
    assert.equal(data.expected.audit.reason, 'security_settings_clamped', name);
  }
  for (const { name, data } of vectors.filter((v) => v.data.kind === 'write' && v.data.expected.status === 401)) {
    assert.ok(data.expected.loosened.length > 0, name);
  }
});

test('description-change vectors: only title and description, never anything else', () => {
  const vectors = run('description-change', descriptionChangeDecision);
  const accepted = vectors.filter((v) => v.data.expected.autoApprove);
  assert.ok(accepted.length >= 4);
  for (const { name, data } of accepted) {
    assert.match(data.expected.approvedHash, /^sha256:[0-9a-f]{64}$/, name);
    assert.notEqual(data.expected.approvedHash, data.expected.pendingHash, name);
    assert.ok(data.expected.changedText.every((member) => ['title', 'description'].includes(member)), name);
  }
});

test('registry-list vectors: riskLowered only for a real lowering of a foreign entry', () => {
  const vectors = run('registry-list', foreignListEntry);
  for (const { name, data } of vectors.filter((v) => v.data.expected.riskLowered !== undefined)) assert.equal(data.expected.riskLowered, true, name);
});
