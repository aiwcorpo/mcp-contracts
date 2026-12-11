// Reference for the registration and the management of a foreign server in the gateway. Used by test-vectors/foreign-server.
// The decisions are pure: what the gateway, the connector, the broker and the files of the operator say is in the input; the output is the answer, the
// calls to the connector in order and what is stored.
import { hostDecision } from './address-policy.mjs';
import { boundSecretDecision } from './bound-secret.mjs';
import { headerNameDecision } from './header-name.mjs';
import { templateDecision } from './header-template.mjs';
import { RESERVED_SYSTEM_IDS, TRAVERSAL_PROBES, anchoredPattern, authorityHasVariable, grammarViolation } from './manifest-rules.mjs';

export const SCHEMA_LIMIT_DEFAULTS = {
  stringMaxLength: 4096, stringMaxLengthByProperty: {}, arrayMaxItems: 100, numberMinimum: -2147483648, numberMaximum: 2147483647,
  descriptionMaxLength: 2000, propertyDescriptionMaxLength: 1000, enumValueMaxLength: 256, schemaMaxNodes: 2000,
};
export const CATALOG_WAIT_ATTEMPTS = 31;
const MAX_INTERNAL_URL = 255;
const LONGEST_SERVER_ID = 'mcp-'.length + 31;

const refused = (reason, extra = {}) => ({ status: 422, error: 'server_rejected', reason, ...extra });

/** The credential of the registry derived from the authentication of a foreign server: no type for the mode none. */
export const deriveCredential = (mode) => (mode === 'none'
  ? { required: false, acceptedTypes: [] }
  : { required: true, acceptedTypes: [mode], type: mode });

/** The refusals of the fields of ForeignAuth that the schema cannot express, or null. */
function authViolation(auth) {
  if (auth.mode === 'none') {
    if (auth.header !== undefined) return 'header_not_applicable';
    return auth.noneAcknowledged === true ? null : 'none_not_acknowledged';
  }
  if (auth.header === undefined) return 'header_required';
  if (!headerNameDecision(auth.header.name, 'foreign-auth').allowed) return 'header_name_not_allowed';
  return templateDecision(auth.header.template).valid ? null : 'header_template_invalid';
}

/** The gateway does not start when MCP_CONNECTOR_URL + /s/ + the longest ServerId + /mcp does not fit the column internal_url of 255 characters. */
export function startupDecision({ connectorUrl }) {
  const longest = connectorUrl.length + '/s/'.length + LONGEST_SERVER_ID.length + '/mcp'.length;
  return longest > MAX_INTERNAL_URL ? { start: false, reason: 'internal_url_too_long', length: longest } : { start: true, length: longest };
}

/**
 * createForeignServer, the checks in the order of the contract: connector configured, the address rule (with the addresses of the gateway and of the
 * connector added to the refused list), plain http, the system, the mode of authentication against the broker, the files of the operator, then the row
 * is stored and the connector asked; every refusal after the row removes it and sends DELETE of the configuration.
 */
export function foreignAddDecision({ body, gateway, resolved, existing = [], broker = null, files = {}, connector = {} }) {
  const nothing = (answer) => ({ ...answer, connectorCalls: [], rowStored: false });
  if (gateway.connectorUrl === null) return nothing(refused('connector_not_configured'));
  const extended = [...gateway.refusedAddresses, ...gateway.connectorAddresses, ...gateway.gatewayAddresses];
  if (!hostDecision(resolved, extended).allowed) return nothing(refused('address_refused'));
  if (new URL(body.foreignUrl).protocol === 'http:' && body.allowPlainHttp !== true) return nothing(refused('plain_http_not_allowed'));
  const serverId = `mcp-${body.system}`;
  if (RESERVED_SYSTEM_IDS.includes(body.system)) return nothing(refused('system_reserved'));
  if (existing.includes(serverId)) return nothing({ status: 409, error: 'server_exists' });
  const violation = authViolation(body.auth);
  if (violation !== null) return nothing(refused(violation));
  if (body.auth.mode !== 'none') {
    const system = broker?.systems.find((s) => s.system === body.system);
    if (system === undefined || !system.supportedTypes.includes(body.auth.mode)) return nothing(refused('credential_mode_not_configured'));
  }
  if (body.discovery !== undefined) {
    const file = files[body.discovery.credentialRef] ?? null;
    const decision = boundSecretDecision({ kind: 'discovery', file, request: { foreignUrl: body.foreignUrl, headerName: body.discovery.headerName } });
    if (!decision.ok) return nothing(refused(decision.reason));
  }
  const calls = ['POST config'];
  const undo = (answer) => ({ ...answer, connectorCalls: [...calls, 'DELETE config'], rowStored: false });
  const config = connector.config ?? { status: 200, ack: { foreign: { status: 'ok', certificate: null }, trustDigest: gateway.trustDigest } };
  if (config.status === 400) return undo(refused('config_rejected', { connectorReason: config.reason }));
  const observed = config.ack.foreign.status;
  const observedReasons = { unreachable: 'foreign_unreachable', tls_handshake_failed: 'foreign_tls_handshake_failed', address_refused: 'foreign_address_refused' };
  if (observed !== 'ok') return undo(refused(observedReasons[observed] ?? 'foreign_unreachable'));
  if (config.ack.trustDigest !== gateway.trustDigest) return undo(refused('connector_policy_mismatch'));
  const attempts = connector.catalog ?? ['ready'];
  const ready = attempts.slice(0, CATALOG_WAIT_ATTEMPTS).findIndex((a) => a === 'ready');
  calls.push(...Array.from({ length: ready === -1 ? Math.min(attempts.length, CATALOG_WAIT_ATTEMPTS) : ready + 1 }, () => 'GET manifest'));
  if (ready === -1) return undo(refused('foreign_catalog_pending'));
  const manifest = connector.manifest ?? { source: 'adapter', system: body.system };
  if (manifest.source !== 'adapter' || manifest.system !== body.system) return undo(refused('manifest_invalid', { manifestReason: 'foreign_manifest_mismatch' }));
  const certificate = config.ack.foreign.certificate;
  const plain = new URL(body.foreignUrl).protocol === 'http:';
  return {
    status: 201,
    connectorCalls: calls,
    rowStored: true,
    serverConfig: {
      serverId, system: body.system, internalUrl: `${gateway.connectorUrl}/s/${serverId}/mcp`, allowPlainHttp: gateway.connectorAllowPlainHttp === true,
      credential: deriveCredential(body.auth.mode), enabled: true, adapter: true, status: 'pending_approval', connection: null,
      pendingConnection: { tlsMode: plain ? 'plain' : certificate?.validatesAsCa ? 'ca' : 'pinned', reason: 'first_connection' },
      wellKnownLocation: 'path', kind: 'foreign',
      foreign: { foreignUrl: body.foreignUrl, allowPlainHttp: body.allowPlainHttp === true, authMode: body.auth.mode },
    },
    entries: 'all_pending',
    newConfigId: true,
  };
}

/** Early refusal of an override of a template variable (and of a template with a variable in the authority); the run-time value check stays the guarantee. */
function variableOverrideViolation({ templates, overrides }) {
  for (const [templateName, variables] of Object.entries(overrides)) {
    const template = templates.find((t) => t.name === templateName);
    if (template !== undefined && authorityHasVariable(template.uriTemplate)) return 'variable_pattern_refused';
    for (const { pattern } of Object.values(variables)) {
      if (!anchoredPattern(pattern) || grammarViolation(pattern) !== null) return 'variable_pattern_refused';
      if (TRAVERSAL_PROBES.some((probe) => new RegExp(pattern, 'u').test(probe))) return 'variable_pattern_refused';
    }
  }
  return null;
}

/**
 * updateForeignServer. system, foreignUrl and allowPlainHttp (and the connection options of a native server) never change: the body is closed, so they are 400.
 * `entries` is [{ name, approved }] before the change; `listed` the foreign names the foreign server lists; `foreignTemplates` the templates it lists.
 * A change of auth.mode changes the credential of the manifest, which is part of every hash, so every entry returns to approval; a narrower include removes entries.
 */
export function foreignPatchDecision({ body, server, entries = [], listed = [], foreignTemplates = [] }) {
  const closed = ['system', 'foreignUrl', 'allowPlainHttp', 'jwtHeader', 'intermediary', 'wellKnownLocation', 'credential'];
  if (closed.some((field) => Object.hasOwn(body, field))) return { status: 400, error: 'invalid_request' };
  if (body.resourceTemplates?.variables !== undefined) {
    const violation = variableOverrideViolation({ templates: foreignTemplates, overrides: body.resourceTemplates.variables });
    if (violation !== null) return refused(violation);
  }
  const answer = { status: 200, newRevision: true, push: true, pullManifest: true };
  if (body.auth !== undefined && body.auth.mode !== server.auth.mode) {
    return { ...answer, credential: deriveCredential(body.auth.mode), entriesAfter: Object.fromEntries(entries.map((e) => [e.name, 'pending_approval'])) };
  }
  if (body.tools?.include !== undefined) {
    const strip = body.tools.stripPrefix ?? server.tools?.stripPrefix ?? '';
    const kept = new Set(listed.filter((name) => body.tools.include.includes(name)).map((name) => (name.startsWith(strip) ? name.slice(strip.length) : name)));
    return { ...answer, removed: entries.map((e) => e.name).filter((name) => !kept.has(name)) };
  }
  return answer;
}

/** updateServer, deleteServer, refreshServer and the view for a server of kind foreign. */
export function foreignOpDecision({ op, kind = 'foreign', body, discovery }) {
  if (op === 'updateServer') {
    if (kind !== 'foreign') return { status: 200 };
    return Object.keys(body).every((field) => field === 'enabled') ? { status: 200 } : refused('foreign_server_managed');
  }
  if (op === 'delete') return { status: 204, connectorCalls: kind === 'foreign' ? ['DELETE config'] : [], affectsResult: false };
  if (op === 'refresh') return { calls: kind === 'foreign' ? ['push config', 'pull manifest'] : ['pull manifest'] };
  if (op === 'view') return { discovery: discovery === undefined ? undefined : { headerName: discovery.headerName, credentialRef: discovery.credentialRef } };
  throw new Error(`unknown op: ${op}`);
}

/** The approval of the connection of a foreign server is about the leg from the connector to the foreign server; the approved mode goes into the configuration, which is pushed at once. */
export function connectionApprovalForeign({ pending, body }) {
  if (pending === null) return { status: 409, error: 'no_pending_connection' };
  if (body.fingerprint !== pending.fingerprint) return { status: 409, error: 'connection_changed' };
  return { status: 200, connectorConfig: { tls: { approved: { mode: body.tlsMode, fingerprint: body.fingerprint } } }, push: true };
}

const withDefaults = (limits) => ({ ...SCHEMA_LIMIT_DEFAULTS, ...limits });
const sameLimits = (a, b) => JSON.stringify(Object.entries(withDefaults(a)).sort()) === JSON.stringify(Object.entries(withDefaults(b)).sort());

/**
 * adoptServer: createForeignServer with adoptServer true takes over mcp-<system> in place when it exists, is in adapter mode and of kind
 * server. `entries` is [{ name, hashBefore, hashAfter, approvedRisk?, riskHint?, invalidatedThreshold? }]. An equal hash keeps the approval; a changed
 * one is pending. An entry approved as READ_ONLY whose hint is higher loses the approval and returns to pending with a floor equal to the hint; a
 * classification that 6.3.2 invalidated is approvable at its threshold without acceptRiskLowering.
 */
export function adoptDecision({ existing, freshMfa = true, entries = [], oldSchemaLimits = {}, newSchemaLimits = {} }) {
  if (existing === null || existing.adapter !== true || existing.kind !== 'server') return refused('adopt_not_applicable');
  if (!freshMfa) return { status: 401, error: 'step_up_required' };
  const preserved = sameLimits(oldSchemaLimits, newSchemaLimits);
  const state = {};
  for (const e of entries) {
    if (e.invalidatedThreshold !== undefined) state[e.name] = { state: 'pending_approval', floor: e.invalidatedThreshold, lowersFloor: false };
    else if (e.hashBefore !== e.hashAfter || !preserved) state[e.name] = { state: 'pending_approval', change: 'changed' };
    else if (e.approvedRisk === 'READ_ONLY' && e.riskHint !== undefined && e.riskHint !== 'READ_ONLY') state[e.name] = { state: 'pending_approval', floor: e.riskHint, readOnlyNeedsAcceptRiskLowering: true };
    else state[e.name] = { state: 'approved' };
  }
  return {
    status: 201, inPlace: true, kind: 'foreign', newConfigId: true, wellKnownLocation: 'path', connection: null, pendingConnection: 'from connector', registryKept: true,
    hashPreserved: preserved, entries: state, auditReason: 'foreign_server_adopted',
  };
}
