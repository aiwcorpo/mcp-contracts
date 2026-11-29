// Reference for the form of the token exchange that the broker sends to the identity provider (RFC 8693, RFC 8707).
// Used by test-vectors/token-exchange-request. Returned as ordered pairs; the subject token is a placeholder in the vectors.
export function exchangeRequestForm({ audience, resource, scope }) {
  const form = [
    ['grant_type', 'urn:ietf:params:oauth:grant-type:token-exchange'],
    ['subject_token', '<subject-token>'],
    ['subject_token_type', 'urn:ietf:params:oauth:token-type:access_token'],
    ['audience', audience],
  ];
  if (resource !== undefined) form.push(['resource', resource]);
  if (scope !== undefined && scope.length > 0) form.push(['scope', scope.join(' ')]);
  return form;
}
