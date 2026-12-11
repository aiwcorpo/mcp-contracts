// Reference for the document of scope type grants (C5, putScopeTypeGrants, profile cloud only): the check of a write and the grants
// the gateway applies, that is, passes to the entity builder and sends to servers in PolicyData.scopeTypeGrants. test-vectors/scope-type-grants.
const GRANT_GROUP = /^mcp-[A-Za-z0-9][A-Za-z0-9._-]*$/;

const reject = (reason) => ({ ok: false, status: 422, error: 'scope_type_grants_rejected', reason });

/**
 * A write of the whole document. `resourceTypes` are the declarations of the registered servers ({type, scopePattern?}). The profile
 * enterprise refuses every write, an empty document too. A group outside mcp- is refused (group_not_grantable), never stored and
 * skipped later: the builder only reads mcp- groups, so such an entry would look like a grant and do nothing.
 */
export function scopeTypeGrantsWriteDecision({ profile, document, resourceTypes = [] }) {
  if (profile !== 'cloud') return reject('scope_type_grants_not_allowed');
  const declared = new Map(resourceTypes.map((d) => [d.type, d]));
  const seen = new Set();
  for (const entry of document.scopeTypeGrants) {
    if (!GRANT_GROUP.test(entry.group)) return reject('group_not_grantable');
    if (seen.has(entry.group)) return reject('group_duplicate');
    seen.add(entry.group);
    for (const type of entry.types) {
      if (!declared.has(type)) return reject('unknown_resource_type');
      if (declared.get(type).scopePattern === undefined) return reject('scope_not_grantable');
    }
  }
  return { ok: true };
}

/**
 * The grants the gateway applies. In the profile enterprise a document stored earlier under cloud is ignored: nothing goes to the
 * builder and nothing to PolicyData, so a change of the profile closes the grants without touching the stored document.
 */
export function appliedScopeTypeGrants({ profile, document }) {
  if (profile !== 'cloud' || document === null || document === undefined) return { scopeTypeGrants: [] };
  return { scopeTypeGrants: document.scopeTypeGrants };
}
