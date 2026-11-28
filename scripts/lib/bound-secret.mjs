// Reference for the files of the operator in MCP_BOUND_SECRETS_DIR: a secret bound to the address it may go to.
// Used by test-vectors/bound-secret. `file` is the parsed content, or null when the file does not exist.
import { createAjv, schemaValidator } from './contracts.mjs';

const validate = schemaValidator(createAjv(), 'bound-secret.schema.json');

const originOf = (url) => new URL(url).origin;

/**
 * kind intermediary: `request` is { internalUrl, allowPlainHttp, jwtHeader }; the refusals of addServer and updateServer in the order
 * missing, invalid (also a file of another kind: a secret of the operator is never sent for another purpose), requires_tls, unbound, conflict.
 * Origins compare in normalised form, so https://h:443 is https://h. Returns { ok: true } or { ok: false, reason } (the reason of 422 server_rejected).
 */
export function boundSecretDecision({ kind, file, request }) {
  if (file === null) return { ok: false, reason: 'intermediary_secret_missing' };
  if (!validate(file) || file.kind !== kind) return { ok: false, reason: 'intermediary_secret_invalid' };
  if (request.allowPlainHttp === true) return { ok: false, reason: 'intermediary_requires_tls' };
  if (!file.origins.map(originOf).includes(originOf(request.internalUrl))) return { ok: false, reason: 'intermediary_secret_unbound' };
  if ((request.jwtHeader ?? 'Authorization').toLowerCase() === 'authorization') return { ok: false, reason: 'jwt_header_conflict' };
  return { ok: true };
}
