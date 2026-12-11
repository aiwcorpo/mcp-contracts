import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listJson } from '../scripts/lib/contracts.mjs';
import { alwaysConfirmDecision, confirmationRequired, installationPolicy, userLevelDecision } from '../scripts/lib/confirmation-level.mjs';
import { clampStoredSettings, securitySettingsView, securitySettingsWriteDecision, freshMfaDecision, operatorBounds } from '../scripts/lib/security-settings.mjs';
import { descriptionChangeDecision } from '../scripts/lib/description-change.mjs';
import { foreignListEntry } from '../scripts/lib/registry-approval.mjs';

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

test('confirmation-level vectors: floor, default and a choice of the user that only raises', () => {
  run('confirmation-level', { policy: installationPolicy, call: confirmationRequired, choice: userLevelDecision, mark: alwaysConfirmDecision });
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
