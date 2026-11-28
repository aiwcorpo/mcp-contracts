// Reference rule for the names of headers that an administrator picks. One list of reserved names for jwtHeader; test-vectors/header-name pins it.

export const RESERVED_NAMES = ['host', 'content-type', 'content-length', 'content-encoding', 'transfer-encoding', 'connection', 'upgrade', 'expect', 'te',
  'trailer', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'cookie', 'set-cookie', 'accept', 'accept-encoding',
  'cache-control', 'pragma', 'user-agent', 'referer', 'origin', 'via', 'forwarded', 'mcp-session-id', 'mcp-protocol-version', 'mcp-name', 'last-event-id',
  'x-request-id', 'x-real-ip', 'true-client-ip', 'x-rewrite-url', 'x-http-method-override'];
export const RESERVED_PREFIXES = ['x-mcp-', 'x-forwarded-', 'x-original-'];

const SYNTAX = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const X_NAME = /^x-[a-z0-9-]{1,62}$/;

export const isReserved = (name) => {
  const lower = name.toLowerCase();
  return RESERVED_NAMES.includes(lower) || RESERVED_PREFIXES.some((prefix) => lower.startsWith(prefix));
};

/**
 * Decision for the name of the header of the internal JWT (jwtHeader). Returns { allowed: true } or { allowed: false, reason }, the reason of
 * the 422 server_rejected: jwt_header_not_allowed. Names compare without regard to case; Authorization and the X- names that are not reserved are allowed.
 */
export function headerNameDecision(name) {
  const reason = 'jwt_header_not_allowed';
  if (!SYNTAX.test(name)) return { allowed: false, reason };
  const lower = name.toLowerCase();
  if (lower === 'authorization') return { allowed: true };
  if (isReserved(name)) return { allowed: false, reason };
  if (X_NAME.test(lower)) return { allowed: true };
  return { allowed: false, reason };
}
