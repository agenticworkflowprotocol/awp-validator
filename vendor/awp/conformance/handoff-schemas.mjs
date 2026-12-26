// Static rules of the AWP schema subset (v1alpha5 spec 5.9): the schemas of step outputs and of
// tool step arguments. Validating values against a schema is the runtime's job; this module only
// decides whether a schema stays within the subset and which fields it allows.

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export const SCHEMA_LIMITS = Object.freeze({
  maxBytes: 32 * 1024,
  maxDepth: 12,
  maxNodes: 512,
  maxProperties: 128,
  maxEnumValues: 128,
  maxPatternLength: 4096,
});

const VALUE_KEYWORDS = new Set(['type', 'enum', 'const', 'required', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', '$ref']);
const ANNOTATIONS = new Set(['title', 'description', 'examples', 'default', '$comment']);
const REF_RE = /^#\/spec\/schemas\/([A-Za-z][A-Za-z0-9_-]{0,62})$/;
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const isCount = v => Number.isInteger(v) && v >= 0;
const isNumber = v => typeof v === 'number' && Number.isFinite(v);
const isText = v => typeof v === 'string';
// What the value of each keyword must be. Subschemas are objects; only additionalProperties may be a boolean.
const KEYWORD_VALUES = {
  type: v => (isText(v) && TYPES.has(v)) || (Array.isArray(v) && v.length > 0 && v.every(t => TYPES.has(t)) && new Set(v).size === v.length),
  enum: v => Array.isArray(v) && v.length > 0,
  required: v => Array.isArray(v) && v.every(isText),
  properties: v => isObj(v) && Object.values(v).every(isObj),
  items: isObj,
  additionalProperties: v => typeof v === 'boolean' || isObj(v),
  anyOf: v => Array.isArray(v) && v.length > 0 && v.every(isObj),
  minItems: isCount, maxItems: isCount, minLength: isCount, maxLength: isCount,
  uniqueItems: v => typeof v === 'boolean',
  pattern: isText,
  minimum: isNumber, maximum: isNumber, exclusiveMinimum: isNumber, exclusiveMaximum: isNumber,
  title: isText, description: isText, $comment: isText,
  examples: Array.isArray,
};

/**
 * Why a pattern is outside the subset (spec 5.9), or undefined: a backreference, lookaround, or a
 * quantified group that contains a quantifier at any depth. Escapes and character classes are
 * skipped, so `(a\+b)+` and `([+*]x)+` are fine.
 */
export function unsafePattern(pattern) {
  const groups = [{ quantified: false }];
  const isQuantifier = ch => ch === '*' || ch === '+' || ch === '?' || ch === '{';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (next >= '1' && next <= '9') return 'backreference';
      if (next === 'k' && pattern[i + 2] === '<') return 'backreference';
      i++;
    } else if (ch === '[') {
      for (i++; i < pattern.length && pattern[i] !== ']'; i++) if (pattern[i] === '\\') i++;
    } else if (ch === '(') {
      const head = pattern.slice(i + 1, i + 4);
      if (/^\?(?:[=!]|<[=!])/.test(head)) return 'lookaround';
      groups.push({ quantified: false });
      if (head[0] === '?') i++;
    } else if (ch === ')') {
      const group = groups.length > 1 ? groups.pop() : { quantified: false };
      const repeated = isQuantifier(pattern[i + 1] ?? '');
      if (repeated && group.quantified) return 'quantified group that contains a quantifier';
      if (group.quantified || repeated) groups.at(-1).quantified = true;
      if (repeated) i++;
    } else if (isQuantifier(ch)) {
      groups.at(-1).quantified = true;
    }
  }
  return undefined;
}

/** The schemas directly below a schema node, with the pointer parts that lead to them. */
function childSchemas(node) {
  const children = [];
  for (const [name, child] of Object.entries(isObj(node.properties) ? node.properties : {})) if (isObj(child)) children.push([['properties', name], child]);
  if (isObj(node.items)) children.push([['items'], node.items]);
  if (isObj(node.additionalProperties)) children.push([['additionalProperties'], node.additionalProperties]);
  (Array.isArray(node.anyOf) ? node.anyOf : []).forEach((child, i) => { if (isObj(child)) children.push([['anyOf', i], child]); });
  return children;
}

function checkPattern(node, base, c) {
  if (typeof node.pattern !== 'string') return;
  const path = c.ptr(...base, 'pattern');
  if (!Number.isInteger(node.maxLength) || node.maxLength > SCHEMA_LIMITS.maxPatternLength) {
    c.err('handoff.schema-pattern', '5.9', path, `pattern needs maxLength of at most ${SCHEMA_LIMITS.maxPatternLength} on the same schema`);
  } else if (unsafePattern(node.pattern)) {
    c.err('handoff.schema-pattern', '5.9', path, `pattern MUST NOT use backreferences, lookaround or a quantified group that contains a quantifier (found: ${unsafePattern(node.pattern)})`);
  } else {
    try { new RegExp(node.pattern, 'u'); } catch { c.err('handoff.schema-pattern', '5.9', path, 'pattern is not a valid ECMA-262 regular expression'); }
  }
}

function checkNode(node, base, c) {
  for (const key of Object.keys(node)) {
    const known = VALUE_KEYWORDS.has(key) || ANNOTATIONS.has(key) || ['properties', 'items', 'additionalProperties', 'anyOf'].includes(key);
    if (!known) c.err('handoff.schema-keyword', '5.9', c.ptr(...base, key), `keyword "${key}" is not part of the AWP schema subset`);
    else if (KEYWORD_VALUES[key] && !KEYWORD_VALUES[key](node[key])) c.err('handoff.schema-invalid', '5.9', c.ptr(...base, key), `the value of "${key}" is not valid for this keyword`);
  }
  if (node.$ref !== undefined) {
    const name = REF_RE.exec(typeof node.$ref === 'string' ? node.$ref : '')?.[1];
    if (name === undefined) c.err('handoff.schema-ref', '5.9', c.ptr(...base, '$ref'), '$ref MUST have the form #/spec/schemas/<name>');
    else if (!Object.hasOwn(c.schemas, name)) c.err('handoff.schema-ref', '5.9', c.ptr(...base, '$ref'), `$ref names "${name}", which is not an entry of spec.schemas`);
  }
  if (isObj(node.properties) && Object.keys(node.properties).length > SCHEMA_LIMITS.maxProperties) {
    c.err('handoff.schema-limits', '5.9', c.ptr(...base, 'properties'), `more than ${SCHEMA_LIMITS.maxProperties} properties`);
  }
  if (Array.isArray(node.enum) && node.enum.length > SCHEMA_LIMITS.maxEnumValues) {
    c.err('handoff.schema-limits', '5.9', c.ptr(...base, 'enum'), `more than ${SCHEMA_LIMITS.maxEnumValues} enum values`);
  }
  checkPattern(node, base, c);
}

/**
 * Check one schema (an entry of spec.schemas, an output schema or an argsSchema).
 * @param {object} schema
 * @param {(string|number)[]} base pointer parts of the schema
 * @param {{schemas: object, err: Function, ptr: Function}} c `schemas` is spec.schemas
 */
export function checkSchema(schema, base, c) {
  let nodes = 0;
  const walk = (node, path, depth) => {
    nodes++;
    if (depth > SCHEMA_LIMITS.maxDepth) return c.err('handoff.schema-limits', '5.9', c.ptr(...path), `schema is deeper than ${SCHEMA_LIMITS.maxDepth} levels`);
    checkNode(node, path, c);
    for (const [parts, child] of childSchemas(node)) walk(child, [...path, ...parts], depth + 1);
  };
  walk(schema, base, 1);
  if (nodes > SCHEMA_LIMITS.maxNodes) c.err('handoff.schema-limits', '5.9', c.ptr(...base), `schema has more than ${SCHEMA_LIMITS.maxNodes} nodes`);
  // TextEncoder instead of Buffer: this module also runs in the browser bundle of the validator.
  if (new TextEncoder().encode(JSON.stringify(schema)).length > SCHEMA_LIMITS.maxBytes) c.err('handoff.schema-limits', '5.9', c.ptr(...base), 'schema is larger than 32 KiB');
}

function referencedNames(schema) {
  const names = new Set();
  const walk = node => {
    const name = REF_RE.exec(typeof node.$ref === 'string' ? node.$ref : '')?.[1];
    if (name !== undefined) names.add(name);
    for (const [, child] of childSchemas(node)) walk(child);
  };
  walk(schema);
  return names;
}

/** Named schemas must not reference themselves, directly or through other named schemas. */
export function checkSchemaRecursion(schemas, c) {
  const refs = new Map(Object.entries(schemas).map(([name, schema]) => [name, referencedNames(schema)]));
  const reaches = (from, target, seen = new Set()) => [...(refs.get(from) ?? [])].some(next => next === target || (!seen.has(next) && reaches(next, target, seen.add(next))));
  for (const name of refs.keys()) {
    if (reaches(name, name)) c.err('handoff.schema-recursion', '5.9', c.ptr('spec', 'schemas', name), `schema "${name}" references itself; recursion is not allowed`);
  }
}

const deref = (node, schemas, hops = 0) => {
  const name = REF_RE.exec(typeof node?.$ref === 'string' ? node.$ref : '')?.[1];
  return name !== undefined && Object.hasOwn(schemas, name) && hops < 64 ? deref(schemas[name], schemas, hops + 1) : node;
};

/**
 * Whether a schema rules out a field path (expression field access, spec 3.9): true when an object
 * along the path sets `additionalProperties: false` and does not list the key. Anything the
 * schema leaves open is not excluded.
 */
export function schemaExcludesPath(schema, keys, schemas) {
  let node = deref(schema, schemas);
  for (const key of keys) {
    if (!isObj(node) || Array.isArray(node.anyOf)) return false;
    if (isObj(node.properties) && Object.hasOwn(node.properties, key)) node = deref(node.properties[key], schemas);
    else if (node.additionalProperties === false) return true;
    else if (isObj(node.items) && /^\d+$/.test(key)) node = deref(node.items, schemas);
    else if (isObj(node.additionalProperties)) node = deref(node.additionalProperties, schemas);
    else return false;
  }
  return false;
}
