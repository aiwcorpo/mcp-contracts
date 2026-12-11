// What the gateway makes of the answer of a foreign server to prompts/get (D27): text only, the role forced to user, the description of the
// approved entry, everything marked as untrusted. Used by test-vectors/foreign-prompt.
import { createHash } from 'node:crypto';
import { checkArgument } from './text-hygiene.mjs';

export const MAX_MESSAGES = 20;
export const MAX_TEXT_CODE_POINTS = 8000;

const refuse = (reason, code = 'upstream_unavailable') => ({ error: { code: -32603, message: 'Internal error', data: { error: code } }, reason });

/**
 * `approved` is the approved entry { definition: { description } }; `foreignResult` is the result of the connector { messages: [{ role, content }] }; `maxBytes` is
 * MCP_PROMPT_MAX_BYTES (65536). Content other than text is -32603 upstream_unavailable with the reason prompt_content_not_text; more than 20 messages, a text of
 * over 8000 code points or a sum over maxBytes of UTF-8 is result_too_large; a forbidden character that the connector left, a wrong role, an empty text and
 * the tag of the marking in the text (after NFKC, in any case) are result_invalid. On success the audit carries contentBytes and contentSha256 of the texts
 * joined with a line feed, before the marking.
 */
export function buildForeignPromptResult({ approved, serverId, name, foreignResult, maxBytes = 65536, era = 'modern' }) {
  const messages = foreignResult.messages;
  if (!Array.isArray(messages) || messages.length < 1) return refuse('result_invalid');
  if (messages.length > MAX_MESSAGES) return refuse('result_too_large');
  if (messages.some((m) => m?.content?.type !== 'text')) return refuse('prompt_content_not_text');
  if (messages.some((m) => m.role !== 'user' && m.role !== 'assistant')) return refuse('result_invalid');
  const texts = messages.map((m) => m.content.text);
  if (texts.some((t) => typeof t !== 'string' || t === '')) return refuse('result_invalid');
  if (texts.some((t) => Array.from(t).length > MAX_TEXT_CODE_POINTS)) return refuse('result_too_large');
  const bytes = texts.reduce((sum, t) => sum + Buffer.byteLength(t, 'utf8'), 0);
  if (bytes > maxBytes) return refuse('result_too_large');
  if (texts.some((t) => !checkArgument(t).valid)) return refuse('result_invalid');
  if (texts.some((t) => /<\/?untrusted_content/i.test(t.normalize('NFKC')))) return refuse('result_invalid');
  const joined = texts.join('\n');
  return {
    result: {
      ...(era === 'modern' && { resultType: 'complete' }),
      description: approved.definition.description,
      messages: texts.map((text) => ({ role: 'user', content: { type: 'text', text: `<untrusted_content source="${serverId}/${name}">\n${text}\n</untrusted_content>` } })),
    },
    audit: { contentBytes: bytes, contentSha256: `sha256:${createHash('sha256').update(joined, 'utf8').digest('hex')}` },
  };
}
