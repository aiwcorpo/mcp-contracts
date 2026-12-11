#!/usr/bin/env node
// Lists the argument patterns of prompts that 9.0.0 refuses: a pattern outside the grammar of PatternGrammar or longer than 512 characters.
// Run it before the gateway is updated: a registered server whose manifest has such a pattern would be manifest_invalid as a whole after the update.
//
//   node scripts/check-prompt-patterns.mjs <manifest.json | https://host/.well-known/mcp-manifest>...
//   node scripts/check-prompt-patterns.mjs --list servers.txt     one file or address per line, blank lines and lines with # first are skipped
//
// Exit code 0 when nothing was found, 1 when a pattern was, 2 when a manifest could not be read.
import { readFileSync } from 'node:fs';
import { grammarViolation } from './lib/manifest-rules.mjs';

const args = process.argv.slice(2);
const sources = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--list') {
    const file = args[++i];
    sources.push(...readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#')));
  } else sources.push(args[i]);
}
if (sources.length === 0) {
  console.error('usage: check-prompt-patterns.mjs <manifest.json | manifest address>... | --list <file>');
  process.exit(2);
}

async function load(source) {
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }
  const document = JSON.parse(readFileSync(source, 'utf8'));
  // A file of test-vectors/manifests wraps the manifest.
  return document.manifest ?? document;
}

let found = 0;
let unreadable = 0;
for (const source of sources) {
  let manifest;
  try {
    manifest = await load(source);
  } catch (error) {
    unreadable += 1;
    console.error(`${source}: cannot read the manifest (${error.message})`);
    continue;
  }
  for (const prompt of manifest.prompts ?? []) {
    for (const rule of prompt.argumentRules ?? []) {
      const reason = grammarViolation(rule.pattern);
      if (reason === null) continue;
      found += 1;
      console.log(`${manifest.serverId ?? source} prompt ${prompt.name} argument ${rule.name}: ${reason}`);
    }
  }
}
process.exit(unreadable > 0 ? 2 : found > 0 ? 1 : 0);
