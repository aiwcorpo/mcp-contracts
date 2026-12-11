// Reference for the template of the header that the connector sends to a foreign server. Used by test-vectors/header-template.
const VALID = /^[ -~]{1,256}$/;

/** A template has exactly one {credential}, at most one {scheme} and no other brace; the characters are [ -~], 1 to 256 of them. */
export function templateDecision(template) {
  if (typeof template !== 'string' || !VALID.test(template)) return { valid: false, reason: 'header_template_invalid' };
  const credential = template.split('{credential}').length - 1;
  const scheme = template.split('{scheme}').length - 1;
  const rest = template.split('{credential}').join('').split('{scheme}').join('');
  if (credential !== 1 || scheme > 1 || rest.includes('{') || rest.includes('}')) return { valid: false, reason: 'header_template_invalid' };
  return { valid: true };
}

/**
 * The value of the header: {credential} is the value after the scheme of X-MCP-Credential (C3) and {scheme} is the scheme. A value outside [!-~] is
 * refused without a call (C10 internal_error, audit reason credential_value_invalid of the connector).
 */
export function renderHeader({ template, credential, scheme }) {
  if (typeof credential !== 'string' || !/^[!-~]+$/.test(credential)) return { refused: true, errorCode: 'internal_error', auditReason: 'credential_value_invalid' };
  return { value: template.replace('{scheme}', () => scheme).replace('{credential}', () => credential) };
}
