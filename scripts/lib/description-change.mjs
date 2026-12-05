// Reference for the automatic acceptance of a change that touches only the title and the description of a pending definition (C5 setting
// autoAcceptDescriptionChanges). test-vectors/description-change.
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import { hashInput, primitiveHashInput } from './definition-hash.mjs';

const TEXT_MEMBERS = ['title', 'description'];
const RISK_ORDER = { READ_ONLY: 0, UPDATE: 1, DESTRUCTIVE: 2 };
const sha256 = (canonical) => 'sha256:' + createHash('sha256').update(canonical, 'utf8').digest('hex');

/** The flat object that definitionHash (tool) or the primitive hash covers; `kind` is tool, resource, resourceTemplate, prompt or adapterPrompt. */
function flatOf(kind, { definition, entry = {} }, server) {
  return kind === 'tool'
    ? hashInput({ tool: definition, manifestEntry: entry, server })
    : primitiveHashInput({ kind, definition, entry, server });
}

const withoutText = (flat) => Object.fromEntries(Object.entries(flat).filter(([member]) => !TEXT_MEMBERS.includes(member)));

/**
 * Whether the gateway approves a pending definition by itself. The comparison is the canonical JSON (RFC 8785) of the flat object of the hash
 * without `title` and `description`, taken from the approved and the pending definition: equal strings mean that only the texts differ.
 * Nothing else is ever accepted: a member that differs (name, inputSchema, outputSchema, annotations, risk, action, additionalGroup, resourceRefs,
 * system, credential, or the fields of a primitive) is definition_changed with the sorted names of the members. A definition that was never
 * approved, a server whose policies wait for approval, an entry pending below its risk floor, a risk that rises (the pending risk or hint above the
 * approved risk, so a classification given below the hint is confirmed by the administrator again; a foreign entry also needs the approved risk to equal the hint, one above
 * it is risk_lowered) and a text with hidden characters stay pending.
 * `approved.server` is given only when the server fields (system, credential) of the approved definition differ from the pending one.
 * `approvedRisk` and `pendingHint` serve entries without a risk of their own (a foreign server); an entry with `risk` is read from itself.
 * While requireMfaForAllApprovals is on every approval needs a fresh MFA, which the gateway cannot give itself, so nothing is approved automatically
 * (mfa_required_for_approvals). `rateLimited` says that the server has used its automatic approvals of the current minute: the last check, so that only a
 * definition that would have been approved counts against the limit; it stays pending (auto_approve_limited). Flags are read strictly: only the boolean true counts.
 * The result carries both full hashes for the audit event.
 */
export function descriptionChangeDecision({ enabled, kind = 'tool', server, approved, pending, approvedRisk, pendingHint, riskLowered = false, policiesPending = false, hiddenCharacters = false, requireMfaForAllApprovals = false, rateLimited = false }) {
  if (enabled !== true) return { autoApprove: false, reason: 'auto_accept_disabled' };
  if (requireMfaForAllApprovals === true) return { autoApprove: false, reason: 'mfa_required_for_approvals' };
  if (approved === null || approved === undefined) return { autoApprove: false, reason: 'never_approved' };
  const before = flatOf(kind, approved, approved.server ?? server);
  const after = flatOf(kind, pending, server);
  const approvedHash = sha256(canonicalize(before));
  const pendingHash = sha256(canonicalize(after));
  if (approvedHash === pendingHash) return { autoApprove: false, reason: 'definition_unchanged' };
  if (policiesPending === true) return { autoApprove: false, reason: 'policies_pending' };
  if (riskLowered === true) return { autoApprove: false, reason: 'risk_lowered' };
  const risk = { from: approved.entry?.risk ?? approvedRisk, to: pending.entry?.risk ?? pendingHint };
  if (risk.from !== undefined && risk.to !== undefined && RISK_ORDER[risk.to] > RISK_ORDER[risk.from]) return { autoApprove: false, reason: 'risk_raised' };
  // An entry without a risk of its own (a foreign server) is judged by its hint: the approved classification must equal it. One given above the hint
  // would be kept without the administrator seeing the hint again, so it is risk_lowered, as one given below it is risk_raised.
  if (pending.entry?.risk === undefined && risk.from !== undefined && risk.to !== undefined && RISK_ORDER[risk.to] < RISK_ORDER[risk.from]) return { autoApprove: false, reason: 'risk_lowered' };
  const restBefore = withoutText(before);
  const restAfter = withoutText(after);
  if (canonicalize(restBefore) !== canonicalize(restAfter)) {
    const members = new Set([...Object.keys(restBefore), ...Object.keys(restAfter)]);
    const changedMembers = [...members].filter((member) => canonicalize(restBefore[member] ?? null) !== canonicalize(restAfter[member] ?? null)).sort();
    return { autoApprove: false, reason: 'definition_changed', changedMembers };
  }
  if (hiddenCharacters === true) return { autoApprove: false, reason: 'hidden_characters' };
  if (rateLimited === true) return { autoApprove: false, reason: 'auto_approve_limited' };
  const changedText = TEXT_MEMBERS.filter((member) => canonicalize(before[member] ?? null) !== canonicalize(after[member] ?? null));
  return { autoApprove: true, auditReason: 'description_change_auto_approved', approvedHash, pendingHash, changedText };
}
