// Reference for the addresses and the headers of the requests that the gateway sends to a server. Used by test-vectors/server-links.

const NAMES = ['mcp-manifest', 'mcp-policy-data', 'mcp-connector-config'];
const isAuthorization = (name) => name.toLowerCase() === 'authorization';
const PATH = /^(\/[A-Za-z0-9._~-]+){2,}$/;

/**
 * Address of a well-known document. `location` is origin (the origin of internalUrl) or path (next to the MCP
 * endpoint, at the base B of the path P of internalUrl, P without its last segment). With path, P needs at least two segments and no dot segment,
 * no trailing slash, no percent encoding, no query and no fragment; otherwise { refused: 'internal_url_path_invalid' } (422 server_rejected). A
 * path of one segment is a refusal, not a silent return to the origin: at the origin lies the manifest of a server exposed at the root, or none.
 */
export function wellKnownUrl(internalUrl, location, name) {
  if (!NAMES.includes(name)) throw new Error(`unknown document: ${name}`);
  const url = new URL(internalUrl);
  if (location === 'origin') return { url: `${url.origin}/.well-known/${name}` };
  // The rule looks at the text of the address: the URL parser would resolve . and .. and hide them.
  const path = /^https?:\/\/[^/?#]*([^?#]*)/i.exec(internalUrl)?.[1] ?? '';
  const valid = PATH.test(path) && !internalUrl.includes('?') && !internalUrl.includes('#') && !path.split('/').some((segment) => segment === '.' || segment === '..');
  if (!valid) return { refused: 'internal_url_path_invalid' };
  return { url: `${url.origin}${path.slice(0, path.lastIndexOf('/'))}/.well-known/${name}` };
}

/**
 * Whether the token of the intermediary may leave: only over https, and either the connection is approved (ca or pinned), or it is not
 * approved yet and the certificate passes the ca validation (chain and host name). `connection` is { approved: boolean, validatesAsCa: boolean }.
 */
export function intermediaryTokenMayLeave({ scheme, connection }) {
  if (scheme !== 'https') return false;
  return connection.approved || connection.validatesAsCa;
}

/**
 * Headers of a request of the gateway (names as they are sent, values with <internal-jwt> and <intermediary-token> for the secrets). `request` is
 * mcp (the MCP endpoint), policy-data (POST) or manifest (GET). The manifest carries no internal JWT. With a jwtHeader other than Authorization
 * the internal JWT is a bare compact JWS in that header and the token of the intermediary, when it may leave, is Authorization: Bearer; the
 * internal JWT never goes to Authorization then.
 */
export function requestHeaders({ request, jwtHeader = 'Authorization', intermediary = false, scheme = 'https', connection = { approved: true, validatesAsCa: true } }) {
  const headers = {};
  const authorizationCarriesJwt = isAuthorization(jwtHeader);
  const sends = intermediary && (!authorizationCarriesJwt || request === 'manifest');
  const mayLeave = sends && intermediaryTokenMayLeave({ scheme, connection });
  if (request !== 'manifest') {
    if (authorizationCarriesJwt) headers.Authorization = 'Bearer <internal-jwt>';
    else headers[jwtHeader] = '<internal-jwt>';
  }
  if (mayLeave) headers.Authorization = 'Bearer <intermediary-token>';
  return { headers, intermediaryToken: !intermediary ? 'none' : mayLeave ? 'sent' : 'withheld' };
}
