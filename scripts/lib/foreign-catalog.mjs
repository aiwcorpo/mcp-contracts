// What the connector puts into the manifest of a foreign server: every entry is checked against the rules of the manifest first,
// and an entry that would break one is left out (logged and counted) instead of making the whole manifest invalid. Used by test-vectors/foreign-catalog.
import { authorityHasVariable, templateVariables } from './manifest-rules.mjs';

const TOOL_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const PROMPT_ARGUMENT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const COMBINATORS = ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else'];

/** Number of nodes of a schema and whether it uses what the connector cannot bound (combinators). */
function schemaShape(schema) {
  let nodes = 0;
  let unbounded = false;
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    nodes += 1;
    for (const [key, value] of Object.entries(node)) {
      if (COMBINATORS.includes(key)) unbounded = true;
      if (key === 'properties' && value !== null && typeof value === 'object') Object.values(value).forEach(walk);
      else if (key === 'items') walk(value);
    }
  };
  walk(schema);
  return { nodes, unbounded };
}

/**
 * `lists` is { tools: [{ name, inputSchema }], resources: [{ name }], resourceTemplates: [{ name, uriTemplate }], prompts: [{ name, description? }] } as the
 * foreign server returned them; `config` is { tools: { include?, stripPrefix? }, resources: { include? }, resourceTemplates: { include? }, prompts: { include? },
 * schemaLimits: { schemaMaxNodes? } }. The selection `include` (foreign names; absent means all, [] none) is applied first and is not a skip. Returns the local names
 * that go into the manifest, the number of entries skipped for a rule and their names.
 */
export function catalogEntries({ lists, config }) {
  const skipped = [];
  const selected = (kind, entries) => {
    const include = config[kind]?.include;
    return include === undefined ? entries : entries.filter((e) => include.includes(e.name));
  };
  const strip = config.tools?.stripPrefix ?? '';
  const maxNodes = config.schemaLimits?.schemaMaxNodes ?? 2000;
  const local = selected('tools', lists.tools ?? []).map((tool) => ({ tool, name: tool.name.startsWith(strip) ? tool.name.slice(strip.length) : tool.name }));
  const counts = new Map();
  for (const { name } of local) counts.set(name, (counts.get(name) ?? 0) + 1);
  const tools = [];
  for (const { tool, name } of local) {
    const shape = schemaShape(tool.inputSchema);
    const skip = Object.hasOwn(tool.inputSchema?.properties ?? {}, 'confirmation_code') || !TOOL_NAME.test(name) || name.includes('__')
      || counts.get(name) > 1 || shape.unbounded || shape.nodes > maxNodes;
    if (skip) skipped.push(tool.name);
    else tools.push(name);
  }
  const resources = selected('resources', lists.resources ?? []).map((r) => r.name);
  const resourceTemplates = [];
  for (const template of selected('resourceTemplates', lists.resourceTemplates ?? [])) {
    if (templateVariables(template.uriTemplate) === null || authorityHasVariable(template.uriTemplate)) skipped.push(template.name);
    else resourceTemplates.push(template.name);
  }
  const prompts = [];
  for (const prompt of selected('prompts', lists.prompts ?? [])) {
    const argumentsOk = (prompt.arguments ?? []).every((a) => PROMPT_ARGUMENT.test(a.name));
    if (typeof prompt.description !== 'string' || prompt.description === '' || !argumentsOk) skipped.push(prompt.name);
    else prompts.push(prompt.name);
  }
  return { entries: { tools, resources, resourceTemplates, prompts }, skipped: skipped.length, skippedNames: skipped };
}
