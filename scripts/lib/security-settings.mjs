// Reference for the security settings of an installation (C5, getSecuritySettings and putSecuritySettings): the bounds that apply now,
// the values a reader sees, the check of a write and the freshness window of the administrator. test-vectors/security-settings.
import { LEVELS, PROFILE_MINIMUM_FLOOR, installationPolicy } from './confirmation-level.mjs';

export const ADMIN_MFA_MAX_AGE_MIN = 300;
export const ADMIN_MFA_MAX_AGE_LIMIT = 900;
export const AUTH_TIME_SKEW = 60;
const MFA_AMR = ['mfa', 'otp', 'hwk', 'totp'];
const rank = (level) => LEVELS.indexOf(level);
const maxLevel = (a, b) => (rank(a) >= rank(b) ? a : b);
const isAge = (value) => Number.isInteger(value);

/**
 * What the operator fixed with variables: the bounds of the settings and the values they start with. `operator` holds
 * { floor, default, userChoice, adminMfaMaxAgeCap, adminMfaOff, autoAcceptAllowed } as the gateway read them (undefined when a variable is not set);
 * `devMode` is dev mode of the README (both consents). A refusal is a start-up error.
 *
 * The cap of adminMfaMaxAge stays closed in the profile enterprise until the operator opens it. The floor, the user choice and the automatic
 * acceptance are opened by the administrator in both profiles: the operator can only forbid them (userChoice=false, autoAcceptAllowed=false) or fix a
 * hard minimum of the floor by setting it explicitly. What the operator sets for floor, default and userChoice is also the value the
 * document starts with; the automatic acceptance always starts off. A variable that is not set changes no bound.
 */
export function operatorBounds({ profile, operator = {}, devMode = false }) {
  const policy = installationPolicy({ profile, floor: operator.floor, default: operator.default, userChoice: operator.userChoice });
  if (!policy.ok) return policy;
  const cap = operator.adminMfaMaxAgeCap;
  if (cap !== undefined && !(isAge(cap) && cap >= ADMIN_MFA_MAX_AGE_MIN && cap <= ADMIN_MFA_MAX_AGE_LIMIT)) return { ok: false, reason: 'admin_mfa_max_age_cap_invalid' };
  if (operator.adminMfaOff === true && !devMode) return { ok: false, reason: 'admin_mfa_off_not_allowed' };
  const cloud = profile === 'cloud';
  const bounds = {
    adminMfaMaxAge: { min: ADMIN_MFA_MAX_AGE_MIN, max: cap ?? (cloud ? ADMIN_MFA_MAX_AGE_LIMIT : ADMIN_MFA_MAX_AGE_MIN) },
    confirmationFloorMinimum: maxLevel(PROFILE_MINIMUM_FLOOR[profile], operator.floor ?? PROFILE_MINIMUM_FLOOR[profile]),
    confirmationUserChoiceAllowed: operator.userChoice !== false,
    autoAcceptDescriptionChangesAllowed: operator.autoAcceptAllowed !== false,
  };
  const initial = {
    adminMfaMaxAge: ADMIN_MFA_MAX_AGE_MIN,
    confirmationFloor: policy.policy.floor,
    confirmationDefault: policy.policy.default,
    confirmationUserChoice: policy.policy.userChoice,
    requireMfaForAllApprovals: false,
    autoAcceptDescriptionChanges: false,
  };
  return { ok: true, bounds, initial, adminMfaOff: operator.adminMfaOff === true };
}

/**
 * The document a reader sees: the stored one, or the initial values of the operator before the first write, brought into the bounds that
 * apply now. A stored value outside them counts as the nearest value inside, as a stored user level below the floor counts as the floor.
 * adminMfaOff is present only when the operator switched the check off (dev mode), never otherwise.
 */
export function securitySettingsView({ profile, operator = {}, devMode = false, stored = null }) {
  const base = operatorBounds({ profile, operator, devMode });
  if (!base.ok) return base;
  const { bounds, initial } = base;
  const source = stored ?? initial;
  const floor = maxLevel(source.confirmationFloor, bounds.confirmationFloorMinimum);
  const view = {
    adminMfaMaxAge: Math.min(Math.max(source.adminMfaMaxAge, bounds.adminMfaMaxAge.min), bounds.adminMfaMaxAge.max),
    confirmationFloor: floor,
    confirmationDefault: maxLevel(source.confirmationDefault, floor),
    confirmationUserChoice: source.confirmationUserChoice && bounds.confirmationUserChoiceAllowed,
    requireMfaForAllApprovals: source.requireMfaForAllApprovals,
    autoAcceptDescriptionChanges: source.autoAcceptDescriptionChanges && bounds.autoAcceptDescriptionChangesAllowed,
    bounds,
    ...(base.adminMfaOff && { adminMfaOff: true }),
  };
  return { ok: true, view };
}

/**
 * At start the gateway brings a stored document inside the bounds that apply then and writes the result back, so that a value cut by a narrow bound does not
 * return silently when the operator widens the bounds later. It is audited as admin_change with reason security_settings_clamped and the fields that
 * changed, before and after; there is no event and no write when nothing is outside. The stored document is compared with the clamped view.
 */
export function clampStoredSettings({ profile, operator = {}, devMode = false, stored }) {
  const read = securitySettingsView({ profile, operator, devMode, stored });
  if (!read.ok) return read;
  const { bounds, adminMfaOff, ...clamped } = read.view;
  const changed = FIELDS.filter((field) => stored[field] !== clamped[field]);
  if (changed.length === 0) return { ok: true, changed: false };
  const pick = (source) => Object.fromEntries(changed.map((field) => [field, source[field]]));
  return { ok: true, changed: true, settings: clamped, audit: { event: 'admin_change', reason: 'security_settings_clamped', settingsBefore: pick(stored), settingsAfter: pick(clamped) } };
}

const FIELDS = ['adminMfaMaxAge', 'confirmationFloor', 'confirmationDefault', 'confirmationUserChoice', 'requireMfaForAllApprovals', 'autoAcceptDescriptionChanges'];

/** The fields of `requested` that make the installation looser than `current`: a larger window, a lower level, a switch turned on that opens a check, or one turned off that closed it. */
export function looseningFields(current, requested) {
  const loosened = [];
  if (requested.adminMfaMaxAge > current.adminMfaMaxAge) loosened.push('adminMfaMaxAge');
  if (rank(requested.confirmationFloor) < rank(current.confirmationFloor)) loosened.push('confirmationFloor');
  if (rank(requested.confirmationDefault) < rank(current.confirmationDefault)) loosened.push('confirmationDefault');
  if (requested.confirmationUserChoice && !current.confirmationUserChoice) loosened.push('confirmationUserChoice');
  if (!requested.requireMfaForAllApprovals && current.requireMfaForAllApprovals) loosened.push('requireMfaForAllApprovals');
  if (requested.autoAcceptDescriptionChanges && !current.autoAcceptDescriptionChanges) loosened.push('autoAcceptDescriptionChanges');
  return loosened;
}

const refuse = (body) => ({ status: 422, ...body });

/**
 * A write of the whole document. `requested` is the body (the six fields, nothing else), `stored` the stored document or null, `freshMfa` whether
 * the token of the caller passes the freshness check with the window in force before the write; `token` ({ now, authTime, acr, amr, acrMfaLevels }) makes the
 * decision compute it from that window (freshMfaDecision) instead. Range and order checks come first (422, nothing
 * changes and no step-up is asked for), then the step-up for a document that loosens anything (401), then the write. A request equal to what a
 * reader sees changes nothing and is not audited. The audit event carries only the fields that changed, before and after.
 */
export function securitySettingsWriteDecision({ profile, operator = {}, devMode = false, stored = null, requested, freshMfa = false, token }) {
  const read = securitySettingsView({ profile, operator, devMode, stored });
  if (!read.ok) return read;
  const { bounds, ...current } = read.view;
  delete current.adminMfaOff;
  const { adminMfaMaxAge: window } = bounds;
  if (!isAge(requested.adminMfaMaxAge) || requested.adminMfaMaxAge < window.min || requested.adminMfaMaxAge > window.max) {
    return refuse({ error: 'admin_mfa_max_age_out_of_range', min: window.min, max: window.max });
  }
  if (rank(requested.confirmationFloor) < rank(bounds.confirmationFloorMinimum)) {
    return refuse({ error: 'confirmation_floor_below_minimum', minimum: bounds.confirmationFloorMinimum });
  }
  if (rank(requested.confirmationDefault) < rank(requested.confirmationFloor)) return refuse({ error: 'confirmation_default_below_floor' });
  if (requested.confirmationUserChoice && !bounds.confirmationUserChoiceAllowed) return refuse({ error: 'confirmation_user_choice_not_allowed' });
  if (requested.autoAcceptDescriptionChanges && !bounds.autoAcceptDescriptionChangesAllowed) return refuse({ error: 'auto_accept_not_allowed' });
  const loosened = looseningFields(current, requested);
  const fresh = token === undefined ? freshMfa : freshMfaDecision({ ...token, maxAge: current.adminMfaMaxAge, off: read.view.adminMfaOff === true }).fresh;
  if (loosened.length > 0 && !fresh) return { status: 401, error: 'step_up_required', loosened };
  const changed = FIELDS.filter((field) => requested[field] !== current[field]);
  const settings = Object.fromEntries(FIELDS.map((field) => [field, requested[field]]));
  if (changed.length === 0) return { status: 200, changed: false, settings };
  const pick = (source) => Object.fromEntries(changed.map((field) => [field, source[field]]));
  return {
    status: 200, changed: true, settings, loosened,
    audit: { event: 'admin_change', reason: 'security_settings_changed', settingsBefore: pick(current), settingsAfter: pick(settings) },
  };
}

/**
 * Whether the token of an administrator is fresh for an operation that needs a fresh MFA: authentication not older than `maxAge` seconds
 * (an auth_time more than 60 s ahead of the clock is not fresh either) and a proof of MFA, `acr` in the configured list or `amr` holding one of mfa, otp, hwk, totp (a fresh password login passes the age and fails the
 * proof). `maxAge` is the effective adminMfaMaxAge; `off` is the dev-mode switch of the operator and skips the whole check.
 */
export function freshMfaDecision({ now, authTime, acr, amr = [], acrMfaLevels = [], maxAge, off = false }) {
  if (off) return { fresh: true };
  if (!Number.isInteger(authTime) || now - authTime > maxAge) return { fresh: false, reason: 'auth_time_too_old' };
  if (authTime - now > AUTH_TIME_SKEW) return { fresh: false, reason: 'auth_time_in_future' };
  const proof = (acr !== undefined && acrMfaLevels.includes(acr)) || amr.some((method) => MFA_AMR.includes(method));
  return proof ? { fresh: true } : { fresh: false, reason: 'mfa_not_proven' };
}

/** Whether a registry approval needs a fresh MFA: the ones that widen access always, the others only with requireMfaForAllApprovals. */
export function approvalNeedsFreshMfa({ widens, requireMfaForAllApprovals }) {
  return widens || requireMfaForAllApprovals === true;
}
