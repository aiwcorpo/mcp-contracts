// Reference of what an administrator sees and what the gateway serves while a server is being connected (CC-249).
// Used by the vectors in test-vectors/server-connection.
import { wellKnownUrl } from './server-links.mjs';

/**
 * The state right after `POST /admin/v1/servers`: the manifest was pulled and nothing is approved. `tools` is [{ name, risk }]. Every tool is
 * pending_approval, a READ_ONLY one included, the policies are pending, the connection is pending and no tool is listed to anyone.
 */
export function firstConnection({ tlsMode, tools }) {
  return {
    status: 'pending_approval',
    connection: null,
    pendingConnection: { tlsMode },
    policies: 'pending_approval',
    tools: Object.fromEntries(tools.map((t) => [t.name, 'pending_approval'])),
    listed: [],
  };
}

/**
 * Whether a tool is listed and callable: the connection AND the policies AND the tool must be approved. A tool of a server whose connection
 * or policies wait is hidden and refused as tool_disabled (audit reason tool_disabled), the same fail-closed answer as for a pending tool;
 * `disabledBy` is approval (C5, DisabledBy). `serverStatus` unreachable or certificate_changed (an approved connection that the server does not
 * meet right now) does not hide the tool but refuses the call as upstream_unavailable (C10).
 */
export function toolAvailability({ connectionApproved, policiesApproved, toolStatus, serverStatus = 'connected' }) {
  if (!connectionApproved || !policiesApproved || toolStatus !== 'approved') {
    return { listed: false, errorCode: 'tool_disabled', disabledBy: 'approval' };
  }
  if (serverStatus === 'unreachable' || serverStatus === 'certificate_changed') return { listed: true, errorCode: 'upstream_unavailable' };
  return { listed: true };
}

/**
 * The connection a pinned or ca server presents against the approved one. `approved` is { tlsMode, fingerprint } and `presented` is
 * { fingerprint, validatesAsCa }. Pinned: another fingerprint makes the server unreachable and records a pending connection (certificate_changed).
 * ca: a renewal that still validates needs nothing; a certificate that no longer validates becomes pending too (ca_validation_failed).
 * plain: nothing to check.
 */
export function connectionCheck({ approved, presented }) {
  if (approved.tlsMode === 'plain') return { status: 'connected' };
  if (approved.tlsMode === 'pinned') {
    return presented.fingerprint === approved.fingerprint
      ? { status: 'connected' }
      : { status: 'certificate_changed', pendingConnection: { tlsMode: presented.validatesAsCa ? 'ca' : 'pinned', reason: 'certificate_changed' } };
  }
  return presented.validatesAsCa
    ? { status: 'connected', connectionRefreshed: presented.fingerprint !== approved.fingerprint }
    : { status: 'certificate_changed', pendingConnection: { tlsMode: 'pinned', reason: 'ca_validation_failed' } };
}

/**
 * What approveServerConnection answers. `pending` is { tlsMode (proposed), fingerprint, validatesAsCa } or null; `body` is { tlsMode, fingerprint };
 * `addedWithAllowPlainHttp` and `scheme` come from the server. 409 first (nothing pending, or another certificate than the one shown), then 422 for a
 * mode the pending connection does not allow.
 */
export function approveConnectionDecision({ pending, body, scheme = 'https', addedWithAllowPlainHttp = false }) {
  if (pending === null) return { status: 409, error: 'no_pending_connection' };
  if (body.fingerprint !== pending.fingerprint) return { status: 409, error: 'connection_changed' };
  const allowed = scheme === 'http'
    ? body.tlsMode === 'plain' && addedWithAllowPlainHttp
    : (body.tlsMode === 'pinned') || (body.tlsMode === 'ca' && pending.validatesAsCa);
  if (!allowed) return { status: 422, error: 'server_rejected', reason: 'tls_mode_not_allowed' };
  return { status: 200, connection: { tlsMode: body.tlsMode, fingerprint: body.fingerprint }, pendingConnection: null };
}

/**
 * Whether the add request is refused because the manifest names another system than the administrator expected. `expectedSystem` is the optional
 * field of the request (null or absent: no check), `manifestSystem` the `system` of the pulled manifest. The check runs before any decision on the
 * serverId, so a server that claims a system whose users hold credentials is refused when the administrator named the system they expected.
 */
export function expectedSystemDecision({ expectedSystem = null, manifestSystem }) {
  if (expectedSystem !== null && expectedSystem !== manifestSystem) return { status: 422, error: 'server_rejected', reason: 'system_mismatch' };
  return { status: 200 };
}

export const CLAIMS_RELEASE = '8.0.0';
export const FOREIGN_RELEASE = '9.0.0';
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** SemVer precedence without pre-release handling beyond "lower than the release": true when `version` is at least `release`; false for a missing or malformed version. */
export function atLeast(version, release) {
  if (typeof version !== 'string' || !SEMVER.test(version)) return false;
  const [a, b] = [version, release].map((v) => v.split(/[-+]/)[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return !/-/.test(version);
}

/**
 * CC-260: before emitting resource, pty, act or allowedAgentClients the gateway checks that the receiver accepts them. A server: the
 * contractsVersion of its approved manifest is at least 8.0.0 (absent means 7.x or older). The broker has no manifest: the gateway
 * configuration must confirm a broker version of at least 8.0.0. A receiver that does not meet the condition gets no call: the client
 * sees upstream_unavailable and the audit reason is contracts_version_unsupported (before the call, instead of a 401 from the old receiver).
 */
export function emissionDecision({ receiver, contractsVersion, confirmedBrokerVersion, claim = 'resource' }) {
  const version = receiver === 'broker' ? confirmedBrokerVersion : contractsVersion;
  // The claim prompt and the purpose connector-config come with 9.0.0 and only to a foreign server (the connector), never to a native one.
  const release = claim === 'prompt' || claim === 'connector-config' ? FOREIGN_RELEASE : CLAIMS_RELEASE;
  if (atLeast(version, release)) return { emit: true };
  return { emit: false, errorCode: 'upstream_unavailable', auditReason: 'contracts_version_unsupported' };
}

const MANIFEST_REASONS = {
  'prompts-valid': 'prompts_invalid',
  'prompt-placeholders-declared': 'prompts_invalid',
  'resources-valid': 'resources_invalid',
  'resource-uri-scheme': 'resources_invalid',
  'resource-templates-valid': 'resource_templates_invalid',
  'uri-template-level1': 'resource_templates_invalid',
  'uri-variables-bound': 'resource_templates_invalid',
  'adapter-variable-pattern-traversal': 'resource_templates_invalid',
  'adapter-template-authority-fixed': 'resource_templates_invalid',
};

/** The manifestReason of a rule of the manifest that fails; undefined for the rules that keep the older reasons or none. */
export const manifestReasonOf = (rule) => MANIFEST_REASONS[rule];

/**
 * createServer for the options of the address and the manifest it meets. `manifest` is { source?, failedRule? }. The path rule
 * of wellKnownLocation path comes right after the syntax of the URL, before anything is resolved; a manifest with source adapter is refused (a
 * foreign server is registered with createForeignServer) and nothing is created.
 */
export function createServerDecision({ internalUrl, wellKnownLocation = 'origin', manifest = {} }) {
  const manifestUrl = wellKnownUrl(internalUrl, wellKnownLocation, 'mcp-manifest');
  if (manifestUrl.refused !== undefined) return { status: 422, error: 'server_rejected', reason: manifestUrl.refused, created: false };
  if (manifest.source === 'adapter') return { status: 422, error: 'server_rejected', reason: 'manifest_invalid', manifestReason: 'adapter_requires_foreign_registration', created: false };
  if (manifest.failedRule !== undefined) {
    const manifestReason = manifestReasonOf(manifest.failedRule);
    return { status: 422, error: 'server_rejected', reason: 'manifest_invalid', ...(manifestReason !== undefined && { manifestReason }), created: false };
  }
  return { status: 201, manifestPulledFrom: manifestUrl.url, created: true };
}

/** The credential of the registry derived from the credential of the manifest: type is the first accepted type, and absent when there is none. */
export function deriveCredentialFromManifest(credential) {
  return credential.acceptedTypes.length === 0
    ? { required: credential.required, acceptedTypes: [] }
    : { required: credential.required, acceptedTypes: credential.acceptedTypes, type: credential.acceptedTypes[0] };
}

/** The fields of the view of a server that carry the options of the connection: absent at the default value (R1), so the view of an older server is as in 8.0.0. */
export function connectionOptionsView({ wellKnownLocation = 'origin', jwtHeader = 'Authorization', intermediary, kind = 'server' }) {
  return {
    ...(wellKnownLocation !== 'origin' && { wellKnownLocation }),
    ...(jwtHeader !== 'Authorization' && { jwtHeader }),
    ...(intermediary !== undefined && { intermediary }),
    ...(kind !== 'server' && { kind }),
  };
}
