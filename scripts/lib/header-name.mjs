// Reference rule for the names of headers that an administrator or the configuration of a foreign server picks.
// One list of reserved names for jwtHeader, ForeignAuth.header.name and discovery.headerName; test-vectors/header-name pins it.

export const RESERVED_NAMES = ['host', 'content-type', 'content-length', 'content-encoding', 'transfer-encoding', 'connection', 'upgrade', 'expect', 'te',
  'trailer', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'cookie', 'set-cookie', 'accept', 'accept-encoding',
  'cache-control', 'pragma', 'user-agent', 'referer', 'origin', 'via', 'forwarded', 'mcp-session-id', 'mcp-protocol-version', 'mcp-name', 'last-event-id',
  'x-request-id', 'x-real-ip', 'true-client-ip', 'x-rewrite-url', 'x-http-method-override'];
export const RESERVED_PREFIXES = ['x-mcp-', 'x-forwarded-', 'x-original-'];
/** Names a foreign server may be addressed with next to Authorization and the X- names. */
export const FOREIGN_EXTRA_NAMES = ['api-key', 'private-token'];

const SYNTAX = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const X_NAME = /^x-[a-z0-9-]{1,62}$/;

export const isReserved = (name) => {
  const lower = name.toLowerCase();
  return RESERVED_NAMES.includes(lower) || RESERVED_PREFIXES.some((prefix) => lower.startsWith(prefix));
};

/**
 * `use` is jwt-header (the header of the internal JWT), foreign-auth (the header the connector sends to a foreign server) or discovery (the header
 * for the lists of a foreign server). Returns { allowed: true } or { allowed: false, reason }, the reason of the 422 server_rejected:
 * jwt_header_not_allowed for jwt-header, header_name_not_allowed for the other two. Names compare without regard to case.
 */
export function headerNameDecision(name, use) {
  const reason = use === 'jwt-header' ? 'jwt_header_not_allowed' : 'header_name_not_allowed';
  if (!SYNTAX.test(name)) return { allowed: false, reason };
  const lower = name.toLowerCase();
  if (lower === 'authorization') return { allowed: true };
  if (isReserved(name)) return { allowed: false, reason };
  if (X_NAME.test(lower)) return { allowed: true };
  if (use !== 'jwt-header' && FOREIGN_EXTRA_NAMES.includes(lower)) return { allowed: true };
  return { allowed: false, reason };
}
