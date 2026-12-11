import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { path } from '../scripts/lib/contracts.mjs';

const run = (...args) => spawnSync(process.execPath, [path('scripts', 'check-prompt-patterns.mjs'), ...args], { encoding: 'utf8' });

test('check-prompt-patterns exits 0 for a manifest whose prompt patterns pass the grammar', () => {
  const result = run(path('test-vectors', 'manifests', 'valid-resources-templates-prompts.json'));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('check-prompt-patterns names the pattern outside the grammar and exits 1', () => {
  const result = run(path('test-vectors', 'manifests', 'invalid-prompt-argument-pattern-outside-grammar.json'));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /mcp-servicedesk prompt summarize_ticket argument ticketId: /);
});

test('check-prompt-patterns reports a pattern longer than 512 characters', () => {
  const result = run(path('test-vectors', 'manifests', 'invalid-prompt-argument-pattern-too-long.json'));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /longer than 512 characters/);
});

test('check-prompt-patterns exits 2 for a manifest it cannot read', () => {
  assert.equal(run(path('test-vectors', 'manifests', 'no-such-file.json')).status, 2);
  assert.equal(run().status, 2);
});
