// Reference for the budget of the connector process: one process serves every foreign server, so a slow or hostile server must not take the
// threads or the memory of the others. Used by test-vectors/connector-limits; the behaviour of threads is checked by the conformance test of the connector.

/** The configuration is refused when maxConcurrentCalls * maxResponseBytes is over half of MCP_CONNECTOR_MAX_IN_FLIGHT_BYTES (400 config_rejected). */
export function budgetDecision({ limits, budget }) {
  const product = limits.maxConcurrentCalls * limits.maxResponseBytes;
  return product > budget.maxInFlightBytes / 2 ? { accepted: false, status: 400, reason: 'limits_over_budget' } : { accepted: true };
}

/**
 * Room for one operation of server S: fewer than maxConcurrentCalls in flight for S, fewer than MCP_CONNECTOR_MAX_IN_FLIGHT in the process and the
 * reserved maxResponseBytes of this operation still inside MCP_CONNECTOR_MAX_IN_FLIGHT_BYTES. Without room the foreign server is not called
 * (upstream_unavailable, audit reason concurrency_limit).
 */
export function admit({ inFlightForServer, inFlightTotal, reservedBytes, limits, budget }) {
  const refuse = (scope) => ({ admitted: false, errorCode: 'upstream_unavailable', auditReason: 'concurrency_limit', scope });
  if (inFlightForServer >= limits.maxConcurrentCalls) return refuse('server');
  if (inFlightTotal >= budget.maxInFlight) return refuse('global-count');
  if (reservedBytes + limits.maxResponseBytes > budget.maxInFlightBytes) return refuse('global-bytes');
  return { admitted: true };
}
