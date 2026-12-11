// Reference for the confirmation policy of an installation (C11): the levels none, destructive and writes, the floor set by the
// operator, the default for a user who chose nothing, and a choice of the user that can only raise. test-vectors/confirmation-level.
export const LEVELS = ['none', 'destructive', 'writes'];
export const PROFILE_DEFAULTS = {
  enterprise: { floor: 'writes', default: 'writes', userChoice: false },
  cloud: { floor: 'destructive', default: 'destructive', userChoice: true },
};
// The lowest floor a profile accepts: in the cloud the owner of an account never goes below destructive; enterprise keeps none.
export const PROFILE_MINIMUM_FLOOR = { enterprise: 'none', cloud: 'destructive' };
const rank = (level) => LEVELS.indexOf(level);
const max = (a, b) => (rank(a) >= rank(b) ? a : b);

/**
 * The policy of an installation from its profile and the settings the operator gave; a refusal is a start-up error of the gateway.
 * A floor below the minimum of the profile is confirmation_floor_below_minimum with the minimum of the profile; a write of the floor
 * through an API answers it as 422 with the body ConfirmationFloorBelowMinimum (common.schema.json).
 */
export function installationPolicy({ profile, floor, default: byDefault, userChoice }) {
  const base = PROFILE_DEFAULTS[profile];
  if (!base) return { ok: false, reason: 'deployment_profile_invalid' };
  const policy = { floor: floor ?? base.floor, default: byDefault ?? base.default, userChoice: userChoice ?? base.userChoice };
  if (rank(policy.floor) < 0 || rank(policy.default) < 0) return { ok: false, reason: 'confirmation_level_invalid' };
  if (rank(policy.floor) < rank(PROFILE_MINIMUM_FLOOR[profile])) {
    return { ok: false, status: 422, reason: 'confirmation_floor_below_minimum', minimum: PROFILE_MINIMUM_FLOOR[profile] };
  }
  if (rank(policy.default) < rank(policy.floor)) return { ok: false, reason: 'confirmation_default_below_floor' };
  return { ok: true, policy };
}

/**
 * The level that applies to one user. With userChoice the higher of the floor and the choice, or the default without one. Without userChoice a
 * choice below the default stops counting, but a choice above it stays: a user's raise is never taken away by switching the choice off, so turning the
 * choice off only tightens.
 */
export function effectiveLevel({ policy, userLevel }) {
  const hasChoice = userLevel !== undefined && userLevel !== null;
  const chosen = hasChoice && (policy.userChoice || rank(userLevel) > rank(policy.default)) ? userLevel : policy.default;
  return max(policy.floor, chosen);
}

/**
 * Whether a tools/call needs a code. READ_ONLY never does. DESTRUCTIVE needs it from destructive up, UPDATE only at writes.
 * alwaysConfirm is the administrator's mark on one tool: it needs a code at every level. An agent cannot give a code, so this
 * rule does not open anything for agents: their ceiling and the agent-no-destructive policy stay as they are.
 */
export function confirmationRequired({ policy, userLevel, risk, alwaysConfirm = false }) {
  if (risk === 'READ_ONLY') return { required: false, level: effectiveLevel({ policy, userLevel }) };
  const level = effectiveLevel({ policy, userLevel });
  if (alwaysConfirm) return { required: true, level, reason: 'always_confirm' };
  const required = risk === 'DESTRUCTIVE' ? rank(level) >= rank('destructive') : rank(level) >= rank('writes');
  return required ? { required, level } : { required, level, auditReason: 'confirmation_not_required' };
}

/**
 * A user sets their level. Without userChoice the level is fixed (409). Below the floor is 422. A level lower than the effective
 * one needs a fresh MFA (401 step_up_required, C5 Fresh MFA); raising needs nothing. null clears the choice and is treated like the default.
 * A change is audited (admin_change, reason confirmation_level_changed) with the stored choice before and after, null for no choice; storing what is already stored is not.
 */
export function userLevelDecision({ policy, currentLevel, requested, freshStepUp = false }) {
  if (!policy.userChoice) return { ok: false, status: 409, error: 'confirmation_level_fixed' };
  if (requested !== null && rank(requested) < 0) return { ok: false, status: 400, error: 'invalid_request' };
  const target = requested === null ? policy.default : requested;
  if (rank(target) < rank(policy.floor)) return { ok: false, status: 422, error: 'confirmation_level_below_floor' };
  const current = effectiveLevel({ policy, userLevel: currentLevel });
  if (rank(max(policy.floor, target)) < rank(current) && !freshStepUp) return { ok: false, status: 401, error: 'step_up_required' };
  const decision = { ok: true, stored: requested, effective: max(policy.floor, target) };
  if (requested === currentLevel) return decision;
  return { ...decision, audit: { reason: 'confirmation_level_changed', levelBefore: currentLevel, levelAfter: requested } };
}

const ALWAYS_CONFIRM_RISKS = ['UPDATE', 'DESTRUCTIVE'];

/**
 * The administrator's mark "always with code" on one tool (PUT and DELETE .../tools/{tool}/always-confirm). `risk` is the approved risk of
 * the tool or null when it has no approved entry, `marked` whether the mark is set. Setting it tightens and needs no step-up; a READ_ONLY tool
 * never asks for a code, so the mark is refused for it. Removing it loosens: a fresh MFA is asked for before anything else. A mark outlives its tool
 * (it belongs to the address), so it can be removed after the tool left the registry: 204 when the mark was set or the tool is known, 404 only when
 * there is no mark and no tool. Only a change is audited.
 */
export function alwaysConfirmDecision({ operation, risk = null, marked = false, known = true, freshMfa = false }) {
  if (operation === 'delete') {
    if (!freshMfa) return { status: 401, error: 'step_up_required' };
    if (!marked && !known) return { status: 404 };
    return marked ? { status: 204, auditReason: 'always_confirm_removed' } : { status: 204 };
  }
  if (!known) return { status: 404 };
  if (risk === null) return { status: 422, error: 'tool_not_approved' };
  if (!ALWAYS_CONFIRM_RISKS.includes(risk)) return { status: 422, error: 'always_confirm_not_applicable' };
  return marked ? { status: 204 } : { status: 204, auditReason: 'always_confirm_set' };
}
