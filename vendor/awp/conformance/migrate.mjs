// Migration of AWP manifests to v1alpha4, v1alpha5 and v1. v1alpha1 and v1alpha2 first move to the
// Kubernetes resource model of v1alpha3 (v1alpha2 has the layout of v1alpha1 plus forEach, which
// carries over unchanged). v1alpha4 only adds fields to v1alpha3, so from v1alpha3 only apiVersion
// changes. v1alpha5 changes the policy syntax and the durations (migrate-v1alpha5.mjs).
// Pure functions on parsed documents; the CLI wrapper is `awp-check.mjs migrate`. v1 has the content of v1alpha5.

import { migrateV1alpha4ToV1alpha5 } from './migrate-v1alpha5.mjs';

const V1ALPHA1 = 'awp.agenticworkflowprotocol.org/v1alpha1';
const V1ALPHA2 = 'awp.agenticworkflowprotocol.org/v1alpha2';
const V1ALPHA3 = 'awp.agenticworkflowprotocol.org/v1alpha3';
const V1ALPHA4 = 'awp.agenticworkflowprotocol.org/v1alpha4';
const V1ALPHA5 = 'awp.agenticworkflowprotocol.org/v1alpha5';
const V1 = 'awp.agenticworkflowprotocol.org/v1';

// Fields that leave metadata, in the order they are placed at the start of spec.
const GOVERNANCE_FIELDS = ['version', 'description', 'owner', 'classification', 'purpose', 'risk', 'integrity', 'signature', 'provenance'];
const METADATA_FIELDS = ['name', 'namespace', 'labels', 'annotations'];

// Values whose keys are data, not field names: never scanned for extension fields.
const OPAQUE_FIELDS = new Set(['default', 'enum', 'filter', 'env', 'labels', 'annotations', 'extensions']);
// Maps whose values are objects with fields: the map keys are data, the values are scanned.
const MAP_FIELDS = new Set(['actionGroups', 'environments', 'tools']);

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Move x- fields of every object into an `extensions` field of the same object. */
function liftExtensions(node) {
  if (Array.isArray(node)) return node.map(liftExtensions);
  if (!isObj(node)) return node;
  const out = {};
  const extensions = {};
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith('x-')) extensions[key] = value;
    else if (OPAQUE_FIELDS.has(key)) out[key] = value;
    else if (MAP_FIELDS.has(key) && isObj(value)) out[key] = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, liftExtensions(v)]));
    else out[key] = liftExtensions(value);
  }
  if (Object.keys(extensions).length) out.extensions = { ...(node.extensions ?? {}), ...extensions };
  return out;
}

/** Policy conditions: a plain value becomes an `equals` operator. */
function migrateRules(rules) {
  return rules.map(rule => {
    if (!isObj(rule) || !isObj(rule.when)) return rule;
    const when = Object.fromEntries(Object.entries(rule.when).map(([attr, v]) => [attr, isObj(v) ? v : { equals: v }]));
    return { ...rule, when };
  });
}

/**
 * Migrate one parsed v1alpha1 or v1alpha2 manifest. Returns { document, notes }; `notes` lists changes an
 * author should review (for example a name that is not a DNS-1123 label).
 */
export function migrateToV1alpha3(doc) {
  if (!isObj(doc) || ![V1ALPHA1, V1ALPHA2].includes(doc.apiVersion)) {
    throw new Error(`expected apiVersion ${V1ALPHA1} or ${V1ALPHA2}`);
  }
  const notes = [];
  const lifted = liftExtensions(doc);
  const meta = lifted.metadata ?? {};
  const governance = {};
  for (const f of GOVERNANCE_FIELDS) if (meta[f] !== undefined) governance[f] = meta[f];
  if (typeof governance.owner === 'string') governance.owner = { team: governance.owner };

  const metadata = {};
  for (const f of METADATA_FIELDS) if (meta[f] !== undefined) metadata[f] = meta[f];
  if (meta.extensions) notes.push('metadata extension fields moved to spec.extensions; consider annotations');
  if (typeof metadata.name === 'string' && !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(metadata.name)) {
    notes.push(`metadata.name "${metadata.name}" is not a DNS-1123 label; rename it`);
  }

  const spec = { ...governance, ...(lifted.spec ?? {}) };
  const extensions = { ...(lifted.extensions ?? {}), ...(meta.extensions ?? {}), ...(spec.extensions ?? {}) };
  delete spec.extensions;
  if (Object.keys(extensions).length) spec.extensions = extensions;
  if (lifted.kind === 'Policy' && Array.isArray(spec.rules)) spec.rules = migrateRules(spec.rules);

  return { document: { apiVersion: V1ALPHA3, kind: lifted.kind, metadata, spec }, notes };
}

/**
 * Migrate one parsed v1alpha1, v1alpha2 or v1alpha3 manifest to v1alpha4. Returns { document, notes }
 * like migrateToV1alpha3.
 */
export function migrateToV1alpha4(doc) {
  if (!isObj(doc) || ![V1ALPHA1, V1ALPHA2, V1ALPHA3].includes(doc.apiVersion)) {
    throw new Error(`expected apiVersion ${V1ALPHA1}, ${V1ALPHA2} or ${V1ALPHA3}`);
  }
  const { document, notes } = doc.apiVersion === V1ALPHA3 ? { document: structuredClone(doc), notes: [] } : migrateToV1alpha3(doc);
  return { document: { ...document, apiVersion: V1ALPHA4 }, notes };
}

/**
 * Migrate one parsed manifest of an older version to v1alpha5. Returns { document, notes } like
 * migrateToV1alpha3.
 */
export function migrateToV1alpha5(doc) {
  if (!isObj(doc) || ![V1ALPHA1, V1ALPHA2, V1ALPHA3, V1ALPHA4].includes(doc.apiVersion)) {
    throw new Error(`expected apiVersion ${V1ALPHA1}, ${V1ALPHA2}, ${V1ALPHA3} or ${V1ALPHA4}`);
  }
  const previous = doc.apiVersion === V1ALPHA4 ? { document: structuredClone(doc), notes: [] } : migrateToV1alpha4(doc);
  const { document, notes } = migrateV1alpha4ToV1alpha5(previous.document);
  return { document, notes: [...previous.notes, ...notes] };
}

/**
 * Migrate one parsed manifest of an alpha version to v1 (spec v1 section 14.5): v1 has the content
 * of v1alpha5, so from there only apiVersion changes. Returns { document, notes }.
 */
export function migrateToV1(doc) {
  if (!isObj(doc) || ![V1ALPHA1, V1ALPHA2, V1ALPHA3, V1ALPHA4, V1ALPHA5].includes(doc.apiVersion)) {
    throw new Error('expected the apiVersion of an alpha version (v1alpha1 to v1alpha5)');
  }
  const { document, notes } = doc.apiVersion === V1ALPHA5 ? { document: structuredClone(doc), notes: [] } : migrateToV1alpha5(doc);
  return { document: { ...document, apiVersion: V1 }, notes };
}

/** The migration function per target version; the stable version is the default target. */
export const MIGRATIONS = Object.freeze({ v1alpha4: migrateToV1alpha4, v1alpha5: migrateToV1alpha5, v1: migrateToV1 });
export const DEFAULT_MIGRATION_TARGET = 'v1';
