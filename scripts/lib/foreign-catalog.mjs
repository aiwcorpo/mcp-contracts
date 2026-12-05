// What the connector puts into the manifest of a foreign server: every entry is checked against the rules of the manifest first,
// and an entry that would break one is left out (logged and counted) instead of making the whole manifest invalid. Used by test-vectors/foreign-catalog.
import { authorityHasVariable, mapShapeViolation, templateVariables, unionShapeViolation } from './manifest-rules.mjs';

const TOOL_NAME = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;
const PROMPT_ARGUMENT = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const FORBIDDEN_COMBINATORS = ['allOf', 'not', 'if', 'then', 'else'];
const FLATTENED = ['anyOf', 'oneOf', 'allOf'];
const MAX_REF_DEPTH = 16;
export const SCHEMA_LIMIT_DEFAULTS = { schemaMaxNodes: 2000, mapMaxProperties: 64, propertyNameMaxLength: 128 };

const isSchemaObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNullBranch = (branch) => isSchemaObject(branch) && branch.type === 'null' && Object.keys(branch).length === 1;

function resolveRef(ref, root) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) return undefined;
  let node = root;
  for (const part of ref.slice(2).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!isSchemaObject(node) || !Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return node;
}

/**
 * The flattening of adapter 2.x, kept so that a server taken over with adoptServer publishes the same schemas and the same
 * definitionHash: a local $ref is resolved; a node without `type` whose single combinator (anyOf, oneOf or allOf) has exactly one
 * branch other than {type: null} becomes that branch; type [X, "null"] becomes X. The keywords of the outer node win over those of
 * the branch or the target. Anything else is left as it is and the rule of the manifest decides. Returns { ok: true, schema } or
 * { ok: false } when a reference does not resolve or references nest deeper than 16.
 */
export function flattenForeignSchema(schema) {
  const root = schema;
  let failed = false;
  const visit = (node, refDepth) => {
    if (failed || !isSchemaObject(node)) return node;
    const merged = {};
    let current = node;
    let depth = refDepth;
    for (;;) {
      for (const [key, value] of Object.entries(current)) if (!Object.hasOwn(merged, key)) merged[key] = value;
      let next;
      if ('$ref' in current) {
        next = resolveRef(current.$ref, root);
        if (next === undefined || ++depth > MAX_REF_DEPTH) { failed = true; return node; }
      } else {
        const keywords = FLATTENED.filter((k) => k in current);
        if (keywords.length === 1 && !('type' in merged) && Array.isArray(current[keywords[0]])) {
          const kept = current[keywords[0]].filter((b) => !isNullBranch(b));
          if (kept.length === 1) next = kept[0];
        }
      }
      if (next === undefined) break;
      for (const key of ['$ref', ...FLATTENED]) delete merged[key];
      if (!isSchemaObject(next)) { failed = true; return node; }
      current = next;
    }
    if (Array.isArray(merged.type)) {
      const types = merged.type.filter((t) => t !== 'null');
      if (types.length === 1) merged.type = types[0];
    }
    const out = { ...merged };
    if (isSchemaObject(out.properties)) out.properties = Object.fromEntries(Object.entries(out.properties).map(([k, v]) => [k, visit(v, depth)]));
    if (out.items !== undefined) out.items = visit(out.items, depth);
    if (Array.isArray(out.prefixItems)) out.prefixItems = out.prefixItems.map((v) => visit(v, depth));
    if (isSchemaObject(out.additionalProperties)) out.additionalProperties = visit(out.additionalProperties, depth);
    for (const key of ['anyOf', 'oneOf']) if (Array.isArray(out[key])) out[key] = out[key].map((v) => visit(v, depth));
    return out;
  };
  const flat = visit(schema, 0);
  if (failed) return { ok: false };
  if (isSchemaObject(flat)) {
    delete flat.$defs;
    delete flat.definitions;
  }
  return { ok: true, schema: flat };
}

/** A map as the connector publishes it: maxProperties and propertyNames.maxLength from schemaLimits when absent or larger. */
function limitedMap(node, limits) {
  const capped = (value, limit) => (Number.isInteger(value) && value >= 0 ? Math.min(value, limit) : limit);
  const names = node.propertyNames === undefined ? { type: 'string' } : node.propertyNames;
  return {
    ...node,
    maxProperties: capped(node.maxProperties, limits.mapMaxProperties),
    propertyNames: isSchemaObject(names) ? { ...names, maxLength: capped(names.maxLength, limits.propertyNameMaxLength) } : names,
  };
}

/**
 * Number of nodes of a flattened schema and whether it uses what the connector cannot bound. The rule is the one of the manifest,
 * through the same functions: allOf, not, if, then and else are never bounded; anyOf and oneOf stay when the union has the allowed
 * shape (unionShapeViolation: 2 to 8 branches, no type next to them, no union anywhere under a branch); a map gets its limits from
 * schemaLimits and must then be a bounded map (mapShapeViolation: no properties next to the value schema, propertyNames only with
 * type, maxLength, minLength and a pattern in the grammar). A tool that breaks it is skipped, so the manifest stays valid.
 */
function schemaShape(schema, limits) {
  let nodes = 0;
  let unbounded = false;
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    nodes += 1;
    if (('anyOf' in node || 'oneOf' in node) && unionShapeViolation(node) !== null) unbounded = true;
    if (isSchemaObject(node.additionalProperties) && mapShapeViolation(limitedMap(node, limits)) !== null) unbounded = true;
    for (const [key, value] of Object.entries(node)) {
      if (FORBIDDEN_COMBINATORS.includes(key)) unbounded = true;
      if (key === 'properties' && value !== null && typeof value === 'object') Object.values(value).forEach(walk);
      else if (key === 'items' || key === 'prefixItems' || key === 'anyOf' || key === 'oneOf') walk(value);
      else if (key === 'additionalProperties' && value !== null && typeof value === 'object') walk(value);
    }
  };
  walk(schema);
  return { nodes, unbounded };
}

/**
 * `lists` is { tools: [{ name, inputSchema }], resources: [{ name }], resourceTemplates: [{ name, uriTemplate }], prompts: [{ name, description? }] } as the
 * foreign server returned them; `config` is { tools: { include?, stripPrefix? }, resources: { include? }, resourceTemplates: { include? }, prompts: { include? },
 * schemaLimits: { schemaMaxNodes?, mapMaxProperties?, propertyNameMaxLength? } }. The selection `include` (foreign names; absent means all, [] none) is applied first and is not a skip. Returns the local names
 * that go into the manifest, the number of entries skipped for a rule and their names.
 */
export function catalogEntries({ lists, config }) {
  const skipped = [];
  const selected = (kind, entries) => {
    const include = config[kind]?.include;
    return include === undefined ? entries : entries.filter((e) => include.includes(e.name));
  };
  const strip = config.tools?.stripPrefix ?? '';
  const limits = { ...SCHEMA_LIMIT_DEFAULTS, ...(config.schemaLimits ?? {}) };
  const local = selected('tools', lists.tools ?? []).map((tool) => ({ tool, name: tool.name.startsWith(strip) ? tool.name.slice(strip.length) : tool.name }));
  const counts = new Map();
  for (const { name } of local) counts.set(name, (counts.get(name) ?? 0) + 1);
  const tools = [];
  for (const { tool, name } of local) {
    const flat = flattenForeignSchema(tool.inputSchema);
    const shape = flat.ok ? schemaShape(flat.schema, limits) : { nodes: 0, unbounded: true };
    const skip = Object.hasOwn(tool.inputSchema?.properties ?? {}, 'confirmation_code') || !TOOL_NAME.test(name) || name.includes('__')
      || counts.get(name) > 1 || shape.unbounded || shape.nodes > limits.schemaMaxNodes;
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
