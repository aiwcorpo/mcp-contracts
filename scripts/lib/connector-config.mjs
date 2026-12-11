// Reference for the configuration that the gateway pushes to the connector and for the reaction of the gateway to 409 config_missing.
// Used by test-vectors/connector-config and config-missing. The connector keeps the configuration in memory only.

export const TTL_SECONDS = 900;

/**
 * What the connector does with a pushed configuration. `held` and `tombstone` are { configId, revision } or null; `offered` is the pushed one. A
 * configuration with another configId replaces the held one whatever the revision (a new add must not meet an old configuration because a clock went
 * back); with the same configId only a strictly higher revision does. A tombstone (left by DELETE for 15 minutes) refuses the same configId with a
 * revision that is not higher, so a late push does not bring a removed server back; another configId (a new add) is accepted. Returns the answer
 * { accepted, revision } and whether the push renews the term of 15 minutes (an accepted push, or an equal one with the same configId).
 */
export function configReplacement({ held = null, tombstone = null, offered }) {
  if (held === null) {
    if (tombstone !== null && tombstone.configId === offered.configId && offered.revision <= tombstone.revision) {
      return { accepted: false, revision: tombstone.revision, renewsTtl: false };
    }
    return { accepted: true, revision: offered.revision, renewsTtl: true };
  }
  if (held.configId !== offered.configId || offered.revision > held.revision) return { accepted: true, revision: offered.revision, renewsTtl: true };
  return { accepted: false, revision: held.revision, renewsTtl: offered.revision === held.revision };
}

/** How the gateway reads the answer of a push: accepted false with a revision above the pushed one is a failed push (the connector holds a newer revision of this configId). */
export function ackOutcome({ pushed, ack }) {
  if (ack.accepted) return { outcome: 'in_sync' };
  return ack.revision > pushed ? { outcome: 'failed', reason: 'connector_holds_newer_revision' } : { outcome: 'in_sync' };
}

/** The checks before the body is looked at: prv equals revision, the segment of the path equals serverId, serverId is mcp-<system>. */
export function bodyCheck({ pathServerId, prv, body }) {
  const refuse = (reason) => ({ status: 400, error: 'config_rejected', reason });
  if (prv !== body.revision) return refuse('revision_mismatch');
  if (body.serverId !== pathServerId) return refuse('server_id_mismatch');
  if (body.serverId !== `mcp-${body.system}`) return refuse('system_mismatch');
  return { status: 200 };
}

/** DELETE: always 204; a tombstone of 15 minutes stays only when a configuration was held. */
export function deleteDecision({ held = null }) {
  return held === null ? { status: 204 } : { status: 204, tombstone: { configId: held.configId, revision: held.revision, seconds: TTL_SECONDS } };
}

/** A configuration that no push has refreshed for 15 minutes is removed, and the requests of its server are 409 config_missing. */
export function ttlState({ ageSeconds }) {
  return ageSeconds >= TTL_SECONDS ? { held: false, answer: { status: 409, error: 'config_missing' } } : { held: true };
}

/**
 * What the connector reports about the leg to the foreign server after a push. `approved` is tls.approved of the configuration ({ mode, fingerprint }
 * or null), `handshake` is { completed, certificate: { fingerprint, validatesAsCa } | null }. certificate_changed: pinned with another fingerprint, or ca
 * with a chain or a host name that does not pass although the handshake completed; tls_handshake_failed: no handshake. For plain the certificate is null.
 */
export function foreignObservation({ approved, handshake }) {
  if (approved !== null && approved.mode === 'plain') return { status: 'ok', certificate: null };
  if (!handshake.completed) return { status: 'tls_handshake_failed', certificate: null };
  const certificate = handshake.certificate;
  if (approved === null) return { status: 'ok', certificate };
  if (approved.mode === 'pinned') return { status: certificate.fingerprint === approved.fingerprint ? 'ok' : 'certificate_changed', certificate };
  return { status: certificate.validatesAsCa ? 'ok' : 'certificate_changed', certificate };
}

const LIMITS = { subject: 1024, issuer: 1024, san: 255, sans: 100 };
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** The connector cuts the strings of the certificate of a foreign server to the limits of PendingConnection and removes control characters before they reach the portal. */
export function truncateCertificate(certificate) {
  const clean = (text, max) => Array.from(text.replace(CONTROL, '')).slice(0, max).join('');
  return {
    ...certificate,
    subject: clean(certificate.subject, LIMITS.subject),
    issuer: clean(certificate.issuer, LIMITS.issuer),
    sans: certificate.sans.slice(0, LIMITS.sans).map((san) => clean(san, LIMITS.san)),
  };
}

/** The reaction of the gateway to the leg observed by the connector. */
export function foreignStatusReaction({ ack, approved }) {
  switch (ack.foreign.status) {
    case 'ok': return { lastError: null, pendingConnection: approved === null ? { reason: 'first_connection' } : null };
    case 'address_refused': return { lastError: 'foreign_address_refused' };
    case 'unreachable': return { lastError: 'foreign_unreachable' };
    case 'tls_handshake_failed': return { lastError: 'foreign_tls_handshake_failed' };
    default: return { status: 'certificate_changed', lastError: 'certificate_changed', pendingConnection: { reason: 'certificate_changed' } };
  }
}

/**
 * What the connector answers to a request under /s/<serverId>/. `path` is manifest, config, policy-data or mcp. A segment that is not
 * a ServerId is 404 without a body; the manifest needs no token; other paths check the token first (401), then the configuration (409 config_missing
 * before the lookup of a session), then, for mcp, the approval of the leg to the foreign server (503 connection_not_approved).
 */
export function receiverAnswer({ serverIdSegment, path, tokenValid = true, configHeld = true, tlsApproved = true, catalog = 'ready', lastCatalogExists = false }) {
  // Nothing under the origin: the well-known paths exist only under /s/<serverId>/ (no segment at all is 404 too).
  if (typeof serverIdSegment !== 'string' || !/^mcp-[a-z][a-z0-9]{1,30}$/.test(serverIdSegment)) return { status: 404 };
  const missing = { status: 409, body: { error: 'config_missing', serverId: serverIdSegment } };
  if (path === 'manifest') {
    if (!configHeld) return missing;
    if (catalog === 'ready' || (catalog === 'failed' && lastCatalogExists)) return { status: 200 };
    return { status: 503, body: { error: 'catalog_pending' } };
  }
  if (!tokenValid) return { status: 401 };
  if (path === 'config') return { status: 200 };
  if (!configHeld) return missing;
  if (path === 'mcp' && !tlsApproved) return { status: 503, body: { error: 'connection_not_approved' } };
  return { status: 200 };
}

/**
 * The header `discovery` of the foreign server and the catalog before the connection is approved: the header leaves only when the certificate passes the ca
 * validation; otherwise the catalog is built without it, and a foreign server that then refuses the lists gives an empty catalog with discovery
 * withheld_until_approval. After the approval the entries appear as pending.
 */
export function discoveryDecision({ hasDiscovery, tlsApproved, validatesAsCa, foreignRefusesWithoutHeader }) {
  if (!hasDiscovery) return { sendHeader: false, discovery: 'none', catalog: 'built' };
  if (tlsApproved || validatesAsCa) return { sendHeader: true, discovery: 'sent', catalog: 'built' };
  return { sendHeader: false, discovery: 'withheld_until_approval', catalog: foreignRefusesWithoutHeader ? 'empty' : 'built' };
}

/**
 * The reaction of the gateway to the answers to one request to a foreign server. `answers` are what the connector answers in turn
 * (config_missing, policy_data_stale, connection_not_approved, ok); `push` is ok or fails; `server` is foreign or server; `request` is manifest or an
 * MCP request (initialize, list, read, tools-call, prompts-get); `parallel` is the number of requests that meet the 409 together. One retry per request,
 * the retry after policy_data_stale included: no chain. The retry of tools/call is allowed (nothing was executed, an exception to the rule that a lost session ends the request) in a new
 * session with a new token; the sessions of the gateway to this server are dropped because the connector does not know them after a restart.
 * connection_not_approved counts as config_missing when the gateway believes the connection is approved.
 */
export function configMissingRetry({ server, request, answers, push = 'ok', parallel = 1, believesApproved = true }) {
  const isConfigMissing = (a) => a === 'config_missing' || (a === 'connection_not_approved' && believesApproved);
  const first = answers[0];
  if (first === 'ok') return { actions: [], result: 'ok' };
  if (server !== 'foreign') {
    return { actions: [], result: 'upstream_unavailable', auditReason: first === 'config_missing' ? 'config_missing' : first };
  }
  if (first !== 'policy_data_stale' && !isConfigMissing(first)) return { actions: [], result: 'upstream_unavailable' };
  const actions = first === 'policy_data_stale' ? ['push-policy-data'] : ['push-config', 'push-policy-data'];
  const pushes = { configPushes: first === 'policy_data_stale' ? 0 : 1, policyDataPushes: 1, requestsRetried: parallel };
  if (first !== 'policy_data_stale' && request !== 'manifest') actions.push('drop-sessions');
  const failed = (extra) => ({ actions, ...pushes, result: 'upstream_unavailable', ...extra });
  const fail = request === 'manifest' ? { serverStatus: 'unreachable', lastError: 'config_missing' } : { auditReason: 'config_missing' };
  if (push !== 'ok') return failed(fail);
  actions.push('retry');
  const retryInfo = request === 'manifest' ? {} : { retryNewSession: first !== 'policy_data_stale', retryNewJti: true };
  const second = answers[1] ?? 'ok';
  if (second === 'ok') return { actions, ...pushes, ...retryInfo, result: 'ok' };
  return { actions, ...pushes, ...retryInfo, result: 'upstream_unavailable', ...fail };
}
