// Generates the vectors of the 9.0.0 settings line: confirmation-level, security-settings, description-change and registry-list. The
// expected values come from scripts/lib; the gateway and the portal must reproduce them. It only adds files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { path } from './lib/contracts.mjs';
import { alwaysConfirmDecision, confirmationRequired, installationPolicy, userLevelDecision } from './lib/confirmation-level.mjs';
import { clampStoredSettings, securitySettingsView, securitySettingsWriteDecision, freshMfaDecision, operatorBounds } from './lib/security-settings.mjs';
import { descriptionChangeDecision } from './lib/description-change.mjs';
import { foreignListEntry } from './lib/registry-approval.mjs';

const writer = (dir) => {
  mkdirSync(path('test-vectors', dir), { recursive: true });
  return (name, value) => writeFileSync(path('test-vectors', dir, `${name}.json`), JSON.stringify(value, null, 2) + '\n');
};

// ---------- confirmation-level ----------
{
  const out = writer('confirmation-level');
  const cloud = installationPolicy({ profile: 'cloud' }).policy;
  const enterprise = installationPolicy({ profile: 'enterprise' }).policy;
  const policy = (name, description, input) => out(name, { description, kind: 'policy', input, expected: installationPolicy(input) });
  policy('policy-enterprise-default', 'Enterprise: writes, as before; the user has nothing to choose.', { profile: 'enterprise' });
  policy('policy-cloud-default', 'Cloud: floor and default destructive, the user may raise to writes.', { profile: 'cloud' });
  policy('policy-cloud-floor-none-refused', 'The cloud floor is at least destructive: floor none is refused with the minimum of the profile (422 where an API writes the floor, a start-up error for the variable).', { profile: 'cloud', floor: 'none' });
  policy('policy-enterprise-floor-none-ok', 'Enterprise keeps the choice of the operator: floor and default none.', { profile: 'enterprise', floor: 'none', default: 'none' });
  policy('policy-default-below-floor-refused', 'A default below the floor is a start-up error.', { profile: 'enterprise', default: 'destructive' });
  policy('policy-unknown-profile-refused', 'An unknown profile is a start-up error.', { profile: 'hybrid' });
  const call = (name, description, input) => out(name, { description, kind: 'call', input, expected: confirmationRequired(input) });
  call('call-enterprise-update', 'Enterprise: UPDATE needs a code, as before.', { policy: enterprise, risk: 'UPDATE' });
  call('call-enterprise-user-level-ignored', 'Without userChoice a stored level is ignored.', { policy: enterprise, userLevel: 'none', risk: 'UPDATE' });
  call('call-cloud-update-without-code', 'Cloud default: UPDATE without a code, audited as confirmation_not_required.', { policy: cloud, risk: 'UPDATE' });
  call('call-cloud-destructive-with-code', 'Cloud default: DESTRUCTIVE needs a code.', { policy: cloud, risk: 'DESTRUCTIVE' });
  call('call-cloud-user-raised-writes', 'A cloud user who chose writes confirms UPDATE as well.', { policy: cloud, userLevel: 'writes', risk: 'UPDATE' });
  call('call-cloud-user-below-floor-ignored', 'A stored level below the floor counts as the floor.', { policy: cloud, userLevel: 'none', risk: 'DESTRUCTIVE' });
  call('call-read-only-never', 'READ_ONLY never needs a code.', { policy: enterprise, risk: 'READ_ONLY' });
  call('call-always-confirm', 'The administrator marked the tool always confirm: a code at the level none.', { policy: { floor: 'none', default: 'none', userChoice: true }, risk: 'UPDATE', alwaysConfirm: true });
  call('call-floor-none-destructive', 'Floor and default none (enterprise, the operator chose it): DESTRUCTIVE without a code.', { policy: { floor: 'none', default: 'none', userChoice: true }, risk: 'DESTRUCTIVE' });
  const choice = (name, description, input) => out(name, { description, kind: 'choice', input, expected: userLevelDecision(input) });
  choice('choice-raise-ok', 'Raising needs no step-up.', { policy: cloud, currentLevel: null, requested: 'writes' });
  choice('choice-below-floor-refused', 'Below the floor: 422.', { policy: cloud, currentLevel: null, requested: 'none' });
  choice('choice-lower-needs-step-up', 'Back from writes to destructive is lowering: 401 step_up_required without a fresh MFA.', { policy: cloud, currentLevel: 'writes', requested: 'destructive' });
  choice('choice-lower-with-step-up-ok', 'The same with a fresh step-up.', { policy: cloud, currentLevel: 'writes', requested: 'destructive', freshStepUp: true });
  choice('choice-clear-lowers', 'Clearing the choice from writes falls back to the default, so it is lowering too.', { policy: cloud, currentLevel: 'writes', requested: null });
  choice('choice-same-level-not-audited', 'Storing the level that is already stored changes nothing and has no audit event.', { policy: cloud, currentLevel: 'writes', requested: 'writes' });
  choice('choice-fixed-enterprise', 'Without userChoice: 409.', { policy: enterprise, currentLevel: null, requested: 'writes' });
  choice('choice-unknown-level', 'An unknown level: 400.', { policy: cloud, currentLevel: null, requested: 'all' });
}

// ---------- confirmation-level: the mark always with code ----------
{
  const out = writer('confirmation-level');
  const cloud = installationPolicy({ profile: 'cloud' }).policy;
  const call = (name, description, input) => out(name, { description, kind: 'call', input, expected: confirmationRequired(input) });
  call('call-always-confirm-read-only-never', 'The mark does not make a READ_ONLY tool ask for a code.', { policy: cloud, risk: 'READ_ONLY', alwaysConfirm: true });
  call('call-always-confirm-update-cloud', 'Cloud default asks no code for UPDATE; the mark does.', { policy: cloud, risk: 'UPDATE', alwaysConfirm: true });
  call('call-always-confirm-destructive-at-writes', 'The level already asks for a code: the call needs one either way.', { policy: { floor: 'writes', default: 'writes', userChoice: false }, risk: 'DESTRUCTIVE', alwaysConfirm: true });
  const off = { floor: 'destructive', default: 'destructive', userChoice: false };
  call('call-user-raise-stays-when-choice-off', 'The administrator turned the user choice off: a user who raised the level to writes keeps it, so turning the choice off only tightens.', { policy: off, userLevel: 'writes', risk: 'UPDATE' });
  call('call-user-choice-below-default-ignored-when-choice-off', 'With the choice off a stored level below the default does not count.', { policy: { floor: 'none', default: 'destructive', userChoice: false }, userLevel: 'none', risk: 'DESTRUCTIVE' });
  call('call-user-choice-below-default-counts-when-choice-on', 'With the choice on the same stored level counts: the user chose less than the default.', { policy: { floor: 'none', default: 'destructive', userChoice: true }, userLevel: 'none', risk: 'DESTRUCTIVE' });
  const mark = (name, description, input) => out(name, { description, kind: 'mark', input, expected: alwaysConfirmDecision(input) });
  mark('mark-put-update-ok', 'Setting the mark tightens: no step-up.', { operation: 'put', risk: 'UPDATE' });
  mark('mark-put-destructive-ok', 'DESTRUCTIVE may be marked.', { operation: 'put', risk: 'DESTRUCTIVE' });
  mark('mark-put-read-only-refused', 'A READ_ONLY tool never asks for a code.', { operation: 'put', risk: 'READ_ONLY' });
  mark('mark-put-not-approved-refused', 'The tool has no approved entry, so its risk is not known.', { operation: 'put', risk: null });
  mark('mark-put-already-marked', 'Setting a mark that is set succeeds and is not audited.', { operation: 'put', risk: 'UPDATE', marked: true });
  mark('mark-delete-without-fresh-mfa', 'Removing the mark loosens: 401 step_up_required, also when the mark is not set.', { operation: 'delete', marked: true });
  mark('mark-delete-not-marked-without-fresh-mfa', 'The step-up comes before the lookup of the mark.', { operation: 'delete', marked: false });
  mark('mark-delete-tool-gone-mark-set', 'The tool left the registry but its mark is still set: it can be removed.', { operation: 'delete', marked: true, known: false, freshMfa: true });
  mark('mark-delete-tool-gone-no-mark', 'No tool and no mark: 404.', { operation: 'delete', marked: false, known: false, freshMfa: true });
  mark('mark-delete-tool-gone-without-fresh-mfa', 'The step-up still comes first.', { operation: 'delete', marked: true, known: false });
  mark('mark-put-unknown-tool-refused', 'A mark is only set on a tool the registry knows.', { operation: 'put', risk: 'UPDATE', known: false });
  mark('mark-delete-with-fresh-mfa', 'With a fresh MFA the mark is removed and audited.', { operation: 'delete', marked: true, freshMfa: true });
  mark('mark-delete-not-marked-with-fresh-mfa', 'Removing a mark that is not set is 204 and not audited.', { operation: 'delete', marked: false, freshMfa: true });
}

// ---------- security-settings ----------
{
  const out = writer('security-settings');
  const view = (name, description, input) => out(name, { description, kind: 'view', input, expected: securitySettingsView(input) });
  const write = (name, description, input) => out(name, { description, kind: 'write', input, expected: securitySettingsWriteDecision(input) });
  const bounds = (name, description, input) => out(name, { description, kind: 'bounds', input, expected: operatorBounds(input) });
  const fresh = (name, description, input) => out(name, { description, kind: 'fresh', input, expected: freshMfaDecision(input) });
  const cloudDoc = { adminMfaMaxAge: 300, confirmationFloor: 'destructive', confirmationDefault: 'destructive', confirmationUserChoice: true, requireMfaForAllApprovals: false, autoAcceptDescriptionChanges: false };
  const enterpriseDoc = { ...cloudDoc, confirmationFloor: 'writes', confirmationDefault: 'writes', confirmationUserChoice: false };
  const open = { profile: 'cloud', stored: cloudDoc };

  view('view-cloud-initial', 'Cloud before the first write: the values of the profile, the whole range of the contract.', { profile: 'cloud' });
  view('view-enterprise-initial', 'Enterprise before the first write: the values of 8.x (window fixed at 300, floor writes, no user choice, no automatic acceptance); the administrator may lower the floor to none and turn both switches on.', { profile: 'enterprise' });
  view('view-enterprise-operator-forbids', 'Enterprise where the operator set MCP_CONFIRMATION_USER_CHOICE=false and MCP_DESCRIPTION_AUTO_ACCEPT_ALLOWED=false: both switches are closed to the administrator.', { profile: 'enterprise', operator: { userChoice: false, autoAcceptAllowed: false } });
  view('view-enterprise-operator-floor-and-cap', 'The operator widens the window cap to 600 and sets the floor and default to destructive explicitly: the floor is a hard minimum, the switches stay open to the administrator.', { profile: 'enterprise', operator: { floor: 'destructive', default: 'destructive', adminMfaMaxAgeCap: 600 } });
  view('view-stored-clamped-by-operator', 'Stored values outside the bounds that apply now count as the nearest value inside: the operator lowered the cap and raised the floor.', {
    profile: 'cloud', operator: { floor: 'writes', default: 'writes', adminMfaMaxAgeCap: 600, userChoice: false },
    stored: { ...cloudDoc, adminMfaMaxAge: 900, confirmationFloor: 'destructive', confirmationDefault: 'destructive', confirmationUserChoice: true, autoAcceptDescriptionChanges: true },
  });
  view('view-dev-mfa-off', 'Dev mode with the check switched off by the operator: adminMfaOff is present, the stored window stays as it was.', { profile: 'cloud', operator: { adminMfaOff: true }, devMode: true, stored: { ...cloudDoc, adminMfaMaxAge: 600 } });
  bounds('bounds-off-without-dev-mode-refused', 'The off switch is refused at start-up outside dev mode.', { profile: 'cloud', operator: { adminMfaOff: true } });
  bounds('bounds-cap-below-300-refused', 'A cap below 300 is a start-up error.', { profile: 'cloud', operator: { adminMfaMaxAgeCap: 120 } });
  bounds('bounds-cap-above-900-refused', 'A cap above 900 is a start-up error.', { profile: 'cloud', operator: { adminMfaMaxAgeCap: 1800 } });
  bounds('bounds-cloud-floor-none-refused', 'The operator floor follows the rule of the profile: none is refused in cloud.', { profile: 'cloud', operator: { floor: 'none' } });

  write('write-cloud-raise-window-needs-step-up', 'A larger window loosens: 401 without a fresh MFA.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 600 } });
  write('write-cloud-raise-window-ok', 'The same with a fresh MFA: stored and audited with the old and the new value.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 600 }, freshMfa: true });
  write('write-cloud-window-above-range-refused', 'Above 900: 422 with the range.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 901 }, freshMfa: true });
  write('write-cloud-window-below-range-refused', 'Below 300: 422 with the range, no step-up asked.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 120 } });
  write('write-cloud-window-above-operator-cap-refused', 'The operator cap is the upper end of the range.', { profile: 'cloud', operator: { adminMfaMaxAgeCap: 600 }, stored: cloudDoc, requested: { ...cloudDoc, adminMfaMaxAge: 900 }, freshMfa: true });
  write('write-cloud-tighten-window-ok', 'A smaller window tightens: no step-up.', { profile: 'cloud', stored: { ...cloudDoc, adminMfaMaxAge: 600 }, requested: cloudDoc });
  write('write-cloud-floor-none-refused', 'Cloud floor none: the body of ConfirmationFloorBelowMinimum with the minimum in force.', { ...open, requested: { ...cloudDoc, confirmationFloor: 'none', confirmationDefault: 'none' }, freshMfa: true });
  write('write-enterprise-floor-below-operator-floor-refused', 'Enterprise where the operator set MCP_CONFIRMATION_FLOOR=writes explicitly: it is a hard minimum, the administrator cannot go below it.', { profile: 'enterprise', operator: { floor: 'writes' }, stored: enterpriseDoc, requested: { ...enterpriseDoc, confirmationFloor: 'destructive', confirmationDefault: 'destructive' }, freshMfa: true });
  write('write-enterprise-floor-lowered-inside-operator-bound-ok', 'The operator set the floor to destructive explicitly: lowering the stored floor to it needs a fresh MFA and is audited.', { profile: 'enterprise', operator: { floor: 'destructive', default: 'writes' }, stored: enterpriseDoc, requested: { ...enterpriseDoc, confirmationFloor: 'destructive' }, freshMfa: true });
  write('write-default-below-floor-refused', 'A default below the floor.', { ...open, requested: { ...cloudDoc, confirmationFloor: 'writes', confirmationDefault: 'destructive' }, freshMfa: true });
  write('write-cloud-raise-floor-no-step-up', 'Raising the floor and the default tightens: no step-up.', { ...open, requested: { ...cloudDoc, confirmationFloor: 'writes', confirmationDefault: 'writes' } });
  write('write-cloud-lower-default-needs-step-up', 'A lower default loosens.', { profile: 'cloud', stored: { ...cloudDoc, confirmationDefault: 'writes' }, requested: cloudDoc });
  write('write-cloud-enable-user-choice-needs-step-up', 'Enabling the choice of the user loosens.', { profile: 'cloud', stored: { ...cloudDoc, confirmationUserChoice: false }, requested: cloudDoc });
  write('write-enterprise-enable-user-choice-ok', 'Enterprise without any operator variable: the administrator enables the user choice (fresh MFA given, audited).', { profile: 'enterprise', stored: enterpriseDoc, requested: { ...enterpriseDoc, confirmationUserChoice: true }, freshMfa: true });
  write('write-enterprise-enable-user-choice-needs-step-up', 'The same without a fresh MFA: 401.', { profile: 'enterprise', stored: enterpriseDoc, requested: { ...enterpriseDoc, confirmationUserChoice: true } });
  write('write-enterprise-user-choice-forbidden-by-operator-refused', 'Enterprise where the operator set MCP_CONFIRMATION_USER_CHOICE=false: the choice cannot be enabled.', { profile: 'enterprise', operator: { userChoice: false }, stored: enterpriseDoc, requested: { ...enterpriseDoc, confirmationUserChoice: true }, freshMfa: true });
  write('write-enterprise-floor-lowered-to-none-ok', 'Enterprise without any operator variable: the administrator lowers floor and default to none (the profile minimum); fresh MFA given, audited.', { profile: 'enterprise', stored: enterpriseDoc, requested: { ...enterpriseDoc, confirmationFloor: 'none', confirmationDefault: 'none' }, freshMfa: true });
  write('write-enterprise-floor-lowered-to-none-needs-step-up', 'The same without a fresh MFA: 401.', { profile: 'enterprise', stored: enterpriseDoc, requested: { ...enterpriseDoc, confirmationFloor: 'none', confirmationDefault: 'none' } });
  write('write-cloud-disable-user-choice-ok', 'Disabling the choice tightens.', { ...open, requested: { ...cloudDoc, confirmationUserChoice: false } });
  write('write-require-mfa-for-approvals-ok', 'Requiring a fresh MFA for every approval tightens: no step-up.', { ...open, requested: { ...cloudDoc, requireMfaForAllApprovals: true } });
  write('write-drop-require-mfa-for-approvals-needs-step-up', 'Dropping it loosens.', { profile: 'cloud', stored: { ...cloudDoc, requireMfaForAllApprovals: true }, requested: cloudDoc });
  write('write-cloud-enable-auto-accept-needs-step-up', 'Enabling the automatic acceptance of description changes loosens.', { ...open, requested: { ...cloudDoc, autoAcceptDescriptionChanges: true } });
  write('write-cloud-enable-auto-accept-ok', 'The same with a fresh MFA.', { ...open, requested: { ...cloudDoc, autoAcceptDescriptionChanges: true }, freshMfa: true });
  write('write-enterprise-enable-auto-accept-ok', 'Enterprise without any operator variable: the administrator enables the automatic acceptance (fresh MFA given, audited).', { profile: 'enterprise', stored: enterpriseDoc, requested: { ...enterpriseDoc, autoAcceptDescriptionChanges: true }, freshMfa: true });
  write('write-enterprise-auto-accept-forbidden-by-operator-refused', 'Enterprise where the operator set MCP_DESCRIPTION_AUTO_ACCEPT_ALLOWED=false: the automatic acceptance cannot be enabled.', { profile: 'enterprise', operator: { autoAcceptAllowed: false }, stored: enterpriseDoc, requested: { ...enterpriseDoc, autoAcceptDescriptionChanges: true }, freshMfa: true });
  write('write-enterprise-auto-accept-allowed-by-operator-ok', 'MCP_DESCRIPTION_AUTO_ACCEPT_ALLOWED=true set explicitly changes nothing: the enterprise administrator may enable it as without the variable.', { profile: 'enterprise', operator: { autoAcceptAllowed: true }, stored: enterpriseDoc, requested: { ...enterpriseDoc, autoAcceptDescriptionChanges: true }, freshMfa: true });
  write('write-disable-auto-accept-ok', 'Turning the automatic acceptance off tightens.', { profile: 'cloud', stored: { ...cloudDoc, autoAcceptDescriptionChanges: true }, requested: cloudDoc });
  write('write-unchanged-not-audited', 'A document equal to what a reader sees changes nothing and has no audit event.', { ...open, requested: cloudDoc });
  write('write-mixed-needs-step-up', 'One loosening field is enough to ask for a step-up although another one tightens.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 450, requireMfaForAllApprovals: true } });
  write('write-first-write-compares-with-initial', 'Before the first write the comparison is made with the initial values of the operator.', { profile: 'cloud', requested: { ...cloudDoc, confirmationFloor: 'writes', confirmationDefault: 'writes' } });

  write('write-raise-window-token-too-old-for-current-window', 'Raising 300 to 900 with an authentication 800 s old: the window in force before the write is 300, so the token is not fresh.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 900 }, token: { now: 10800, authTime: 10000, amr: ['otp'] } });
  write('write-raise-window-token-judged-by-old-window-not-new', 'The same age would pass the new window of 900, but the check uses the old one.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 900 }, token: { now: 10650, authTime: 10000, amr: ['otp'] } });
  write('write-raise-600-to-900-token-650-old', 'From a stored 600 to 900 with a token 650 s old: not fresh.', { profile: 'cloud', stored: { ...cloudDoc, adminMfaMaxAge: 600 }, requested: { ...cloudDoc, adminMfaMaxAge: 900 }, token: { now: 10650, authTime: 10000, amr: ['otp'] } });
  write('write-raise-600-to-900-token-500-old', 'The same with a token 500 s old: fresh for the window of 600.', { profile: 'cloud', stored: { ...cloudDoc, adminMfaMaxAge: 600 }, requested: { ...cloudDoc, adminMfaMaxAge: 900 }, token: { now: 10500, authTime: 10000, amr: ['otp'] } });
  write('write-raise-window-token-password-only', 'A fresh password login is not a proof of MFA, so a loosening is refused.', { ...open, requested: { ...cloudDoc, adminMfaMaxAge: 600 }, token: { now: 10010, authTime: 10000, amr: ['pwd'] } });
  write('write-tighten-token-ignored', 'A tightening needs no fresh token at all.', { ...open, requested: { ...cloudDoc, requireMfaForAllApprovals: true }, token: { now: 99999, authTime: 1, amr: [] } });
  write('write-raise-window-check-off-in-dev', 'With the dev-mode switch of the operator the check passes whatever the token says.', { profile: 'cloud', operator: { adminMfaOff: true }, devMode: true, stored: cloudDoc, requested: { ...cloudDoc, adminMfaMaxAge: 900 }, token: { now: 99999, authTime: 1, amr: [] } });
  const clamp = (name, description, input) => out(name, { description, kind: 'clamp', input, expected: clampStoredSettings(input) });
  clamp('clamp-nothing-outside', 'Stored values inside the bounds: no write and no event.', { profile: 'cloud', stored: cloudDoc });
  clamp('clamp-window-and-floor', 'The operator narrowed the bounds: the stored values are rewritten to the clamped ones and audited, so they do not return when the bounds widen.', { profile: 'cloud', operator: { floor: 'writes', default: 'writes', adminMfaMaxAgeCap: 600 }, stored: { ...cloudDoc, adminMfaMaxAge: 900 } });
  clamp('clamp-switches-closed-by-operator', 'The operator forbade the user choice and the automatic acceptance (variables set to false) after the administrator had turned them on.', { profile: 'enterprise', operator: { userChoice: false, autoAcceptAllowed: false }, stored: { ...enterpriseDoc, confirmationUserChoice: true, autoAcceptDescriptionChanges: true } });
  fresh('fresh-future-auth-time-within-skew-ok', 'An auth_time 60 s ahead of the clock is a skew, still fresh.', { now: 10000, authTime: 10060, amr: ['otp'], maxAge: 300 });
  fresh('fresh-future-auth-time-beyond-skew-refused', 'More than 60 s ahead is not fresh.', { now: 10000, authTime: 10061, amr: ['otp'], maxAge: 300 });
  fresh('fresh-at-limit', 'Exactly maxAge seconds old with an amr proof is fresh.', { now: 10300, authTime: 10000, amr: ['pwd', 'otp'], maxAge: 300 });
  fresh('fresh-one-second-too-old', 'One second more is not.', { now: 10301, authTime: 10000, amr: ['otp'], maxAge: 300 });
  fresh('fresh-wider-window-ok', 'The same age passes with a window of 600.', { now: 10500, authTime: 10000, amr: ['otp'], maxAge: 600 });
  fresh('fresh-password-only-refused', 'A fresh password login is not a proof of MFA.', { now: 10010, authTime: 10000, amr: ['pwd'], maxAge: 300 });
  fresh('fresh-acr-proof-ok', 'An acr from the configured list is a proof.', { now: 10100, authTime: 10000, acr: 'urn:example:mfa', acrMfaLevels: ['urn:example:mfa'], maxAge: 300 });
  fresh('fresh-missing-auth-time-refused', 'No auth_time: not fresh.', { now: 10100, amr: ['otp'], maxAge: 300 });
  fresh('fresh-check-off-dev-only', 'The dev-mode switch skips the check.', { now: 99999, authTime: 1, amr: [], maxAge: 300, off: true });
}

// ---------- description-change ----------
{
  const out = writer('description-change');
  const server = { system: 'wiki', credential: { required: true, acceptedTypes: ['user-secret'] } };
  const tool = {
    name: 'create_page',
    title: 'Create page',
    description: 'Creates a page in the wiki.',
    inputSchema: { type: 'object', properties: { title: { type: 'string', maxLength: 200 } }, required: ['title'], additionalProperties: false },
    annotations: { readOnlyHint: false, destructiveHint: false },
  };
  const entry = { risk: 'UPDATE', action: 'update', resourceRefs: [] };
  const approved = { definition: tool, entry };
  const withDefinition = (patch, entryPatch = {}) => ({ definition: { ...tool, ...patch }, entry: { ...entry, ...entryPatch } });
  const decide = (name, description, input) => out(name, { description, input, expected: descriptionChangeDecision(input) });
  const base = { enabled: true, kind: 'tool', server, approved };

  decide('description-changed-accepted', 'Only the description differs: approved by the gateway, both hashes in the result.', { ...base, pending: withDefinition({ description: 'Creates a page in the wiki space of the caller.' }) });
  decide('title-and-description-changed-accepted', 'Title and description together are still only text.', { ...base, pending: withDefinition({ title: 'New page', description: 'Creates a new wiki page.' }) });
  decide('title-removed-accepted', 'Dropping the optional title is a change of text.', { ...base, pending: { definition: { name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: tool.annotations }, entry } });
  decide('setting-off-stays-pending', 'With the setting off nothing is approved by the gateway.', { ...base, enabled: false, pending: withDefinition({ description: 'Creates a page.' }) });
  decide('first-approval-never-automatic', 'A definition that was never approved always waits for an administrator.', { ...base, approved: null, pending: withDefinition({ description: 'Creates a page.' }) });
  decide('input-schema-changed-rejected', 'A changed inputSchema, with or without a new description.', { ...base, pending: withDefinition({ description: 'Creates a page.', inputSchema: { ...tool.inputSchema, properties: { title: { type: 'string', maxLength: 200 }, body: { type: 'string', maxLength: 5000 } } } }) });
  decide('output-schema-added-rejected', 'An added outputSchema.', { ...base, pending: withDefinition({ outputSchema: { type: 'object', properties: { id: { type: 'string', maxLength: 64 } }, additionalProperties: false } }) });
  decide('annotation-changed-rejected', 'A changed annotation is not text, even when the description changed too.', { ...base, pending: withDefinition({ description: 'Creates a page.', annotations: { readOnlyHint: false, destructiveHint: true } }, {}) });
  decide('name-changed-rejected', 'A changed name.', { ...base, pending: withDefinition({ name: 'create_wiki_page' }) });
  decide('resource-refs-changed-rejected', 'resourceRefs are part of the policy of the tool.', { ...base, pending: withDefinition({ description: 'Creates a page.' }, { resourceRefs: [{ argument: 'title', type: 'Wiki::Space' }] }) });
  decide('additional-group-changed-rejected', 'An additional group changes who may call.', { ...base, pending: withDefinition({}, { additionalGroup: 'mcp-wiki-admin' }) });
  decide('risk-raised-rejected', 'The entry of the manifest rises from UPDATE to DESTRUCTIVE: risk_raised, not a change of text.', { ...base, pending: withDefinition({ description: 'Creates a page.' }, { risk: 'DESTRUCTIVE', action: 'delete' }) });
  decide('risk-lowered-entry-rejected', 'An entry pending below its risk floor stays pending.', { ...base, pending: withDefinition({ description: 'Creates a page.' }), riskLowered: true });
  decide('server-credential-changed-rejected', 'A change of the credential of the server is a change of the definition hash.', { ...base, approved: { ...approved, server: { ...server, credential: { required: true, acceptedTypes: ['user-oauth'] } } }, pending: withDefinition({ description: 'Creates a page.' }) });
  decide('policies-pending-rejected', 'The policies of the server wait for approval: its tools are blocked and nothing is approved on the side.', { ...base, pending: withDefinition({ description: 'Creates a page.' }), policiesPending: true });
  decide('hidden-characters-rejected', 'The text hygiene check still applies: a description with a hidden character stays pending.', { ...base, pending: withDefinition({ description: 'Creates a page.' }), hiddenCharacters: true });
  decide('mfa-required-for-approvals-nothing-automatic', 'While every approval needs a fresh MFA the gateway approves nothing by itself.', { ...base, pending: withDefinition({ description: 'Creates a page.' }), requireMfaForAllApprovals: true });
  decide('enabled-string-true-is-off', 'Flags are strict: the string "true" is not true.', { ...base, enabled: 'true', pending: withDefinition({ description: 'Creates a page.' }) });
  decide('approved-server-null-uses-pending-server', 'An explicit null server of the approved side falls back to the server of the pending one.', { ...base, approved: { ...approved, server: null }, pending: withDefinition({ description: 'Creates a page.' }) });
  decide('rate-limited-stays-pending', 'The server used its automatic approvals of this minute: the definition waits for a human, however harmless the change.', { ...base, pending: withDefinition({ description: 'Creates a page.' }), rateLimited: true });
  decide('rate-limited-does-not-hide-other-refusals', 'A definition that would be refused anyway keeps its own reason; only an approval that would happen is limited.', { ...base, pending: withDefinition({ name: 'create_wiki_page' }), rateLimited: true });
  decide('unchanged-nothing-to-approve', 'Equal hashes: there is nothing pending.', { ...base, pending: approved });
  const foreignApproved = { definition: { ...tool, annotations: { readOnlyHint: false, destructiveHint: false } }, entry: { resourceRefs: [] } };
  decide('foreign-description-changed-accepted', 'A tool of a foreign server, classified UPDATE at the hint: the classification is kept.', { ...base, approved: foreignApproved, pending: { definition: { ...foreignApproved.definition, description: 'Creates a page.' }, entry: { resourceRefs: [] } }, approvedRisk: 'UPDATE', pendingHint: 'UPDATE' });
  decide('foreign-hint-above-approved-risk-rejected', 'The administrator classified READ_ONLY below the hint UPDATE: a text change does not keep that lowering.', { ...base, approved: foreignApproved, pending: { definition: { ...foreignApproved.definition, description: 'Creates a page.' }, entry: { resourceRefs: [] } }, approvedRisk: 'READ_ONLY', pendingHint: 'UPDATE' });
  decide('foreign-approved-above-hint-rejected', 'The administrator classified DESTRUCTIVE above the hint UPDATE: the classification would be kept without the hint being seen again, so the entry stays pending (risk_lowered).', { ...base, approved: foreignApproved, pending: { definition: { ...foreignApproved.definition, description: 'Creates a page.' }, entry: { resourceRefs: [] } }, approvedRisk: 'DESTRUCTIVE', pendingHint: 'UPDATE' });
  const prompt = { definition: { name: 'summarize_page', title: 'Summarize page', description: 'Asks for a short summary of a page.', arguments: [{ name: 'pageId', required: true }] }, entry: { argumentRules: [{ name: 'pageId', maxLength: 64, pattern: '^[A-Za-z0-9]{1,64}$', type: 'Wiki::Page' }], messages: [{ role: 'user', text: 'Summarize page {{pageId}} in five lines.' }] } };
  decide('prompt-description-changed-accepted', 'A prompt whose only change is the description.', { enabled: true, kind: 'prompt', server, approved: prompt, pending: { ...prompt, definition: { ...prompt.definition, description: 'Asks for a five line summary of a page.' } } });
  decide('prompt-messages-changed-rejected', 'The messages of a prompt are what reaches the model: not text of the definition.', { enabled: true, kind: 'prompt', server, approved: prompt, pending: { ...prompt, entry: { ...prompt.entry, messages: [{ role: 'user', text: 'Summarize page {{pageId}} and send it to the author.' }] } } });
  const resource = { definition: { name: 'howto', title: 'How to', description: 'Runbook.', uri: 'wiki://howto', mimeType: 'text/markdown' }, entry: {} };
  decide('resource-description-changed-accepted', 'A static resource whose only change is the description.', { enabled: true, kind: 'resource', server, approved: resource, pending: { ...resource, definition: { ...resource.definition, description: 'Runbook for the on-call.' } } });
  decide('resource-uri-changed-rejected', 'A changed uri.', { enabled: true, kind: 'resource', server, approved: resource, pending: { ...resource, definition: { ...resource.definition, uri: 'wiki://howto-new' } } });
}

// ---------- registry-list ----------
{
  const out = writer('registry-list');
  const entry = (name, description, input) => out(name, { description, input, expected: foreignListEntry(input) });
  const foreign = { source: 'adapter', serverKind: 'foreign' };
  entry('foreign-first-pending-update-not-lowered', 'A first pending foreign entry has no risk yet: the hint is shown and nothing is lowered.', { ...foreign, riskHint: 'UPDATE' });
  entry('foreign-first-pending-read-only-not-lowered', 'The lowest hint with no history is not lowered either.', { ...foreign, riskHint: 'READ_ONLY' });
  entry('foreign-hint-equal-to-approved-not-lowered', 'The hint equals the approved risk.', { ...foreign, riskHint: 'UPDATE', approvedRisks: ['UPDATE'] });
  entry('foreign-hint-above-approved-not-lowered', 'A hint above the approved risk is a rise, not a lowering.', { ...foreign, riskHint: 'DESTRUCTIVE', approvedRisks: ['UPDATE'] });
  entry('foreign-hint-below-approved-lowered', 'The hint lies below the approved risk: a real lowering.', { ...foreign, riskHint: 'READ_ONLY', approvedRisks: ['UPDATE'] });
  entry('foreign-hint-below-earlier-hint-lowered', 'The hint of an earlier version was higher; the floor keeps it.', { ...foreign, riskHint: 'UPDATE', earlierHints: ['DESTRUCTIVE'] });
  entry('foreign-floor-from-highest-of-both-lowered', 'The floor is the highest of the approved risks and the earlier hints.', { ...foreign, riskHint: 'UPDATE', approvedRisks: ['READ_ONLY', 'UPDATE'], earlierHints: ['DESTRUCTIVE'] });
  entry('adapter-of-kind-server-has-no-hint', 'The hint belongs to foreign servers only.', { source: 'adapter', serverKind: 'server', riskHint: 'UPDATE', approvedRisks: ['DESTRUCTIVE'] });
  entry('manifest-entry-has-no-hint', 'An entry of a manifest has no hint here; its risk is judged by the pull rule.', { source: 'manifest', serverKind: 'foreign', riskHint: 'READ_ONLY', approvedRisks: ['UPDATE'] });
}
