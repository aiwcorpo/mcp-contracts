// Reference for agents and the authentication mode none of a foreign server. The broker checks the eligibility of an agent in the modes with
// a credential; in the mode none it is not called, so the gateway decides. Used by test-vectors/foreign-eligibility.
import { promptNotFound } from './prompt-render.mjs';
import { resourceNotFound } from './resources-endpoint.mjs';

/**
 * `pty` is absent for a human, agent or delegated; `event` is tools/call, resources/read or prompts/get. An agent (and a delegated principal) gets a
 * server in the mode none only when noneAgentsAllowed is true. The refusal has the shape of an access refusal (D5): access_denied for a tool, the same -32602
 * bytes as every other refusal for a read and a prompt; the audit reason is principal_not_eligible.
 */
export function noneModeDecision({ pty = null, mode, noneAgentsAllowed = false, event, uri, name }) {
  if (mode !== 'none' || pty === null || noneAgentsAllowed === true) return { allowed: true };
  if (event === 'tools/call') return { allowed: false, errorCode: 'access_denied', auditReason: 'principal_not_eligible' };
  const error = event === 'resources/read' ? resourceNotFound(uri) : promptNotFound(name);
  return { allowed: false, error, auditReason: 'principal_not_eligible' };
}

/**
 * Change of noneAgentsAllowed in updateForeignServer: turning it on needs a fresh MFA whatever else the body holds and writes its own admin_change
 * (foreign_none_agents_allowed_enabled); turning it off needs none.
 */
export function noneAgentsAllowedChange({ before, after }) {
  if (before !== true && after === true) return { freshMfa: true, auditReason: 'foreign_none_agents_allowed_enabled' };
  return { freshMfa: false };
}
