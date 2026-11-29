// What the connector may do on the connection to a foreign server. The rules that fit a decision are here; the rest (one session per operation,
// no cookie store, a TLS trust context per server) is checked by the conformance test of the connector. Used by test-vectors/connector-foreign.
import { renderHeader } from './header-template.mjs';

const MAX_PAGES = 20;
const MAX_ENTRIES = 500;

/**
 * The headers sent to a foreign server. `incoming` is what the gateway sent to the connector; none of it is forwarded: not the internal JWT, not an
 * X-MCP-* header, nothing else. Only the headers of the MCP protocol, the header of auth.header (rendered from the template, for a call, a read and a prompt,
 * with the credential of X-MCP-Credential) and, for the lists of the catalog, the header of discovery. `kind` is call or list.
 */
export function foreignRequestHeaders({ config, incoming = {}, kind }) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (kind === 'call' && config.auth.mode !== 'none') {
    const credential = incoming['X-MCP-Credential'];
    const rendered = renderHeader({ template: config.auth.header.template, credential: credential?.split(' ').slice(1).join(' '), scheme: credential?.split(' ')[0] });
    if (rendered.refused) return { refused: true, errorCode: rendered.errorCode, auditReason: rendered.auditReason };
    headers[config.auth.header.name] = rendered.value;
  }
  if (kind === 'list' && config.discovery !== undefined) headers[config.discovery.headerName] = config.discovery.headerValue;
  return { headers };
}

/** A redirect would carry a header with a credential to another address: 3xx is an error, never followed. */
export const redirectDecision = (status) => (status >= 300 && status < 400 ? { follow: false, outcome: 'error', reason: 'redirect_refused' } : { follow: false, outcome: 'proceed' });

/** A list of the catalog is read page by page: at most 20 pages and 500 entries. `nextCursor` says whether the foreign server offers another page. */
export function listPagingDecision({ pages, entries, nextCursor }) {
  if (!nextCursor) return { continue: false };
  if (pages >= MAX_PAGES) return { continue: false, capped: 'pages' };
  if (entries >= MAX_ENTRIES) return { continue: false, capped: 'entries' };
  return { continue: true };
}

/** A request of a foreign server to the client (sampling, elicitation, roots, any other) is answered with -32601; a notification in the stream is ignored. */
export function serverRequestReply({ method, notification = false }) {
  if (notification) return { ignored: true };
  return { reply: { error: { code: -32601, message: 'Method not found' } } };
}
