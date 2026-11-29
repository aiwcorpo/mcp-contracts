// The one rule that turns the annotations and the name of a foreign tool into a hint of its risk. The connector writes the annotations of the
// manifest from this result and the gateway computes the hint from the same annotations and name, so both agree and the hash of a tool does not
// change when a server is taken over from adapter 2.x (LocalRisk). The hint is never applied by itself: approval needs an explicit risk.
const ORDER = { READ_ONLY: 0, UPDATE: 1, DESTRUCTIVE: 2 };
const DESTRUCTIVE_WORDS = ['delete', 'drop', 'remove', 'purge', 'truncate', 'destroy', 'wipe', 'erase', 'del', 'rm', 'revoke', 'unlink', 'kill', 'terminate', 'reset', 'clear'];

/** Words of a local name: split at a lower to upper case boundary, lower-cased, then at every character outside a-z (digits too). */
const wordsOf = (name) => name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);

const hasDestructiveWord = (name) => wordsOf(name).some((word) => DESTRUCTIVE_WORDS.includes(word) || (word.endsWith('s') && DESTRUCTIVE_WORDS.includes(word.slice(0, -1))));

/** `annotations` may be undefined; a value that is not a boolean counts as absent. `name` is the local name, after stripPrefix. */
export function riskHint(annotations, name) {
  const destructive = typeof annotations?.destructiveHint === 'boolean' ? annotations.destructiveHint : undefined;
  const readOnly = typeof annotations?.readOnlyHint === 'boolean' ? annotations.readOnlyHint : undefined;
  let risk;
  if (destructive === true) risk = 'DESTRUCTIVE';
  else if (readOnly === true) risk = 'READ_ONLY';
  else if (destructive === false) risk = 'UPDATE';
  else risk = 'DESTRUCTIVE';
  if (ORDER[risk] < ORDER.DESTRUCTIVE && hasDestructiveWord(name)) risk = 'DESTRUCTIVE';
  return risk;
}

/** The annotations the connector writes into the manifest for a hint. */
export function annotationsFor(risk) {
  if (risk === 'READ_ONLY') return { readOnlyHint: true, destructiveHint: false };
  if (risk === 'UPDATE') return { readOnlyHint: false, destructiveHint: false };
  return { readOnlyHint: false, destructiveHint: true };
}
