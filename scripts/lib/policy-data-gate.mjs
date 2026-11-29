// Reference rule that binds the starter (7.0.0, push model of CC-249): a server evaluates a tools/call only with policy data that
// is at least as new as the revision in the token and only for policies that the gateway has approved. `held` is the policy data the
// server holds, as it read it from the last push: { revision, approvedPoliciesHash?, overridesValid } or null when it holds none;
// `prv` is the revision claim of the internal JWT (null when absent). The server never fetches data itself.
// Since 8.0.0 the gate also covers resources/read (CC-259).
// A server that is behind answers 409 policy_data_stale before it does anything else with the request, which tells the gateway to push
// and repeat the call once. Every other refusal is the unavailable error of the server (C10 upstream_unavailable), never access_denied,
// and never an evaluation with older data.
export function policyDataGate({ ownHash, held, prv, method = 'tools/call', receiverMode = 'native', configHeld = true, azp, pty = null }) {
  if (receiverMode === 'connector' || receiverMode === 'adapter') return multiServerGate({ held, prv, method, receiverMode, configHeld, azp, pty });
  // CC-259: the gate covers tools/call and resources/read. prompts/get never reaches a native server (the gateway renders it), and the lists
  // are not evaluated against policy data by the server.
  if (method !== 'tools/call' && method !== 'resources/read') return { decision: 'continue' };
  if (held === null || (prv !== null && prv > held.revision)) {
    return { decision: 'deny', errorCode: 'policy_data_stale', reason: 'policy_data_stale', httpStatus: 409, gatewayAction: 'push_and_retry_once' };
  }
  const refuse = (reason) => ({ decision: 'deny', errorCode: 'upstream_unavailable', reason, gatewayAction: 'none' });
  if (held.approvedPoliciesHash === undefined) return refuse('policies_not_approved');
  if (held.approvedPoliciesHash !== ownHash) return refuse('policies_differ');
  if (!held.overridesValid) return refuse('overrides_invalid');
  return { decision: 'continue' };
}

/** Whether data just pushed replaces the data held: only a strictly newer revision does; an older or equal one never does. */
export const acceptRevision = (heldRevision, offeredRevision) => heldRevision === null || offeredRevision > heldRevision;

/** What POST /.well-known/mcp-policy-data answers: `accepted` and the revision the server holds afterwards. */
export function pushDecision({ held, offered }) {
  const accepted = acceptRevision(held === null ? null : held.revision, offered.revision);
  return { accepted, revision: accepted ? offered.revision : held.revision };
}

/**
 * The gateway side of one tools/call (C14): it sends the call with prv = the revision of its own policy data; on policy_data_stale it
 * pushes that data and repeats the call once with a new token; there is no third attempt. `gateway` is its data { revision,
 * approvedPoliciesHash?, overridesValid }; `pushReachesServer` false models a push that fails. Returns the number of calls and pushes and
 * what the client gets: executed, or upstream_unavailable (C10).
 */
export function gatewayCall({ ownHash, held, gateway, pushReachesServer = true }) {
  let state = held;
  const first = policyDataGate({ ownHash, held: state, prv: gateway.revision });
  if (first.decision === 'continue') return { calls: 1, pushes: 0, result: 'executed' };
  if (first.gatewayAction !== 'push_and_retry_once') return { calls: 1, pushes: 0, result: 'upstream_unavailable', reason: first.reason };
  if (pushReachesServer) state = pushDecision({ held: state, offered: gateway }).accepted ? gateway : state;
  const second = policyDataGate({ ownHash, held: state, prv: gateway.revision });
  if (second.decision === 'continue') return { calls: 2, pushes: 1, result: 'executed' };
  return { calls: 2, pushes: 1, result: 'upstream_unavailable', reason: second.reason };
}

/**
 * What POST /.well-known/mcp-policy-data answers before it looks at the data: `prv` of the token is the revision of the body, so a body whose
 * `revision` differs is 400 invalid_request and changes nothing (a token minted for one revision cannot carry another).
 */
export function pushBodyCheck({ prv, bodyRevision }) {
  return prv === bodyRevision ? { status: 200 } : { status: 400, error: 'invalid_request' };
}

/**
 * How the gateway reads the answer of a push. `pushed` is the revision it sent, `ack` is { accepted, revision }. accepted false with a revision
 * greater than the pushed one means the server holds data that this gateway does not have (the push changed nothing and the server will refuse
 * calls with the gateway's prv as stale only until it catches up): the push failed and the gateway logs it. accepted false with the same revision
 * is the periodic push of unchanged data and is fine.
 */
export function ackOutcome({ pushed, ack }) {
  if (ack.accepted) return { outcome: 'in_sync' };
  return ack.revision > pushed ? { outcome: 'failed', reason: 'server_holds_newer_revision' } : { outcome: 'in_sync' };
}

/**
 * The gate of a receiver that has no policies of its own: the connector, and the sidecar of an adapter on the starter of 9.0.0. The connector covers tools/call,
 * resources/read and prompts/get (it serves the prompts of the foreign server it fronts), the sidecar tools/call. Order: (1) a configuration is held, otherwise
 * 409 config_missing (connector only); (2) the policy data is held and prv is not above its revision, otherwise 409 policy_data_stale; there is no approved hash, so the policy
 * steps (policies_not_approved, policies_differ, overrides_invalid) do not apply and the overrides are ignored; (3) the check of the client before any work: azp of a token
 * without pty only from allowedClients, with pty agent or delegated only from allowedAgentClients. The refusal of (3) looks like the one of a native server:
 * access_denied for a tool, -32602 with the bytes of a native server for a read and a prompt, audit reason policy_forbid. Every receiver of C2 that serves these methods does (3).
 */
function multiServerGate({ held, prv, method, receiverMode, configHeld, azp, pty }) {
  const covered = receiverMode === 'connector' ? ['tools/call', 'resources/read', 'prompts/get'] : ['tools/call'];
  if (!covered.includes(method)) return { decision: 'continue' };
  if (receiverMode === 'connector' && !configHeld) return { decision: 'deny', errorCode: 'config_missing', reason: 'config_missing', httpStatus: 409, gatewayAction: 'push_config_and_retry_once' };
  if (held === null || (prv !== null && prv > held.revision)) {
    return { decision: 'deny', errorCode: 'policy_data_stale', reason: 'policy_data_stale', httpStatus: 409, gatewayAction: 'push_and_retry_once' };
  }
  const list = pty === null ? held.allowedClients : held.allowedAgentClients ?? [];
  if (!list.includes(azp)) {
    return method === 'tools/call'
      ? { decision: 'deny', errorCode: 'access_denied', reason: 'policy_forbid', gatewayAction: 'none' }
      : { decision: 'deny', jsonRpcCode: -32602, reason: 'policy_forbid', gatewayAction: 'none' };
  }
  return { decision: 'continue' };
}
