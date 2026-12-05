// Reference for the groups the gateway adds to a user from the configuration of the installation (implicit groups): only
// mcp-<system>-<read|write|destructive> of registered systems, never an additional group or a group of a platform component.
// test-vectors/implicit-groups.
export const RISK_SUFFIXES = ['read', 'write', 'destructive'];

/** Start-up check of the configuration; a refusal stops the gateway. */
export function implicitGroupsConfigDecision({ profile, config }) {
  if (!config.enabled) return { ok: true };
  if (profile !== 'cloud') return { ok: false, reason: 'implicit_groups_not_allowed' };
  if (!Array.isArray(config.risks) || config.risks.length === 0 || config.risks.some((r) => !RISK_SUFFIXES.includes(r))) {
    return { ok: false, reason: 'implicit_groups_invalid' };
  }
  return { ok: true };
}

/**
 * The groups of a request. `idpGroups` are the groups of the token of the IdP (only mcp-* are used, as always); `systems` the
 * systems of registered servers; `principalType` is what the gateway derives from pty of C2 and nothing else: user when pty is
 * absent, agent (also a service account of the IdP registered as an agent) or delegated. A service account of the IdP that is not
 * registered as an agent has no pty, so it arrives here as user and gets implicit groups. An absent principalType is a mistake of
 * the caller, never "pty absent", and gets none. Only a human gets implicit groups: an agent or a delegated call keeps the groups of
 * the IdP alone, so a plan group never hands write groups to automation. With `forSystem` (an
 * internal JWT to one server) only the implicit groups of that system go into grp; the groups of the IdP go there whole.
 */
export function implicitGroups({ profile, config, idpGroups, systems, forSystem, principalType }) {
  const own = [...new Set(idpGroups.filter((g) => g.startsWith('mcp-')))];
  const check = implicitGroupsConfigDecision({ profile, config });
  if (!check.ok) return { error: check.reason };
  const member = config.whenMemberOf === undefined || config.whenMemberOf === null || idpGroups.includes(config.whenMemberOf);
  if (!config.enabled || !member || principalType !== 'user') return { groups: own.sort(), implicit: [] };
  const excluded = new Set(config.excludeSystems ?? []);
  const implicit = [];
  for (const system of [...systems].sort()) {
    if (excluded.has(system)) continue;
    if (forSystem !== undefined && system !== forSystem) continue;
    for (const risk of RISK_SUFFIXES) {
      if (config.risks.includes(risk)) implicit.push(`mcp-${system}-${risk}`);
    }
  }
  return { groups: [...new Set([...own, ...implicit])].sort(), implicit: implicit.filter((g) => !own.includes(g)).sort() };
}
