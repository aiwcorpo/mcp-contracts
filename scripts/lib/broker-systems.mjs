// Reference for the rules of a system of the broker that concern the foreign adapter and the token exchange. SystemRules.java of the
// broker holds the rest; test-vectors/broker-systems pins what is new. `config` is the configuration of the broker (broker.token-exchange.*),
// `others` the systems that already hold an exchange target.
const FOREIGN_TYPE_SETS = ['user-secret', 'service-account', 'token-exchange'];

/** The first refusal of a write of a system, or { ok: true }; a refusal is 422 system_rejected with the reason. */
export function systemDecision({ body, config, others = [] }) {
  const refuse = (reason) => ({ ok: false, status: 422, error: 'system_rejected', reason });
  const types = body.supportedTypes ?? [];
  const exchange = types.includes('token-exchange');
  if (body.adapter === 'mcp-foreign') {
    if (types.length !== 1 || !FOREIGN_TYPE_SETS.includes(types[0])) return refuse('credential_type_not_supported_by_adapter');
    if (body.whoami !== undefined) return refuse('whoami_not_applicable');
  }
  if (body.exchangeResource !== undefined && !exchange) return refuse('exchange_resource_not_applicable');
  if (body.exchangeScope !== undefined && !exchange) return refuse('exchange_scope_not_applicable');
  if (exchange) {
    if (config.reservedAudiences.includes(body.exchangeAudience)) return refuse('exchange_audience_reserved');
    if (!config.allowedAudiences.includes(body.exchangeAudience)) return refuse('audience_not_allowed');
    if (body.exchangeResource !== undefined && !config.allowedResources.includes(body.exchangeResource)) return refuse('resource_not_allowed');
    if ((body.exchangeScope ?? []).some((value) => !config.allowedScopes.includes(value))) return refuse('scope_not_allowed');
    if (others.some((o) => o.exchangeAudience === body.exchangeAudience)) return refuse('exchange_target_in_use');
    if (body.exchangeResource !== undefined && others.some((o) => o.exchangeResource === body.exchangeResource)) return refuse('exchange_target_in_use');
  }
  return { ok: true };
}
