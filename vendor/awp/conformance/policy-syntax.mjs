// Semantic rules of the policy syntax of v1alpha5 (spec 8.1 and 8.3): shorthand enums and match
// expressions. The structure is checked by the JSON Schema.

const RISK_LEVELS = ['low', 'medium', 'high', 'critical'];
const CLASSIFICATIONS = ['public', 'internal', 'confidential', 'personal', 'restricted', 'sensitive', 'secret'];
// Attributes with an order, so that gt, gte, lt and lte apply (spec 7.2, 7.7).
const ORDERED_ATTRIBUTES = new Set(['risk.level', 'data.classification']);
const ACTOR_TYPES = ['agent', 'human', 'runtime', 'system'];
const ATTRIBUTES = new Set(['action', 'environment.name', 'risk.level', 'data.classification', 'destination.provider', 'destination.region', 'model.provider', 'model.name', 'actor.type', 'workflow.name', 'step.id', 'agent.id']);
const ORDERING_OPERATORS = new Set(['gt', 'gte', 'lt', 'lte']);
const EXTENSION_KEY_RE = /^x-[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const ACTION_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+)*(\.\*)?$/;

/** The closed value set of an attribute, if it has one. */
function allowedValues(key) {
  if (key === 'risk.level') return RISK_LEVELS;
  if (key === 'data.classification') return CLASSIFICATIONS;
  if (key === 'actor.type') return ACTOR_TYPES;
  return undefined;
}

function checkExpression(expression, base, c) {
  const { key, operator, values } = expression;
  if (!ATTRIBUTES.has(key)) {
    if (!EXTENSION_KEY_RE.test(key)) c.err('policy.unknown-key', '8.3', c.ptr(...base, 'key'), `"${key}" is neither an attribute of section 8.3 nor an extension attribute (x-...)`);
    // Whether an extension attribute is ordered is its implementation's matter; one value is not.
    else if (ORDERING_OPERATORS.has(operator) && values.length !== 1) c.err('policy.operator-values', '8.3', c.ptr(...base, 'values'), `operator "${operator}" takes exactly one value`);
    return;
  }
  if (ORDERING_OPERATORS.has(operator)) {
    if (!ORDERED_ATTRIBUTES.has(key)) c.err('policy.operator-not-ordered', '8.3', c.ptr(...base, 'operator'), `operator "${operator}" needs an ordered attribute (data.classification, risk.level), not "${key}"`);
    else if (values.length !== 1) c.err('policy.operator-values', '8.3', c.ptr(...base, 'values'), `operator "${operator}" takes exactly one value`);
  }
  const allowed = allowedValues(key);
  values.forEach((value, i) => {
    const valid = key === 'action' ? ACTION_KEY_RE.test(value) : !allowed || allowed.includes(value);
    if (!valid) c.err('policy.value-invalid', '8.3', c.ptr(...base, 'values', i), `"${value}" is not a value of ${key}`);
  });
}

/**
 * 8.3: the match expressions of every rule of a Policy.
 * @param {object[]} rules spec.rules
 * @param {{err: Function, ptr: Function}} c
 */
export function checkPolicyRules(rules, c) {
  rules.forEach((rule, i) => {
    (Array.isArray(rule.when) ? rule.when : []).forEach((expression, j) => checkExpression(expression, ['spec', 'rules', i, 'when', j], c));
  });
}

/** 8.1: a `requireApproval` shorthand needs the approvers of the workflow's approval object. */
export function checkPolicyShorthands(spec, c) {
  if ((spec.approval?.approvers ?? []).length > 0) return;
  for (const [group, fields] of Object.entries(spec.policies ?? {})) {
    if (group === 'include' || group === 'extensions') continue;
    for (const [field, effect] of Object.entries(fields)) {
      if (effect === 'requireApproval') {
        c.err('policy.require-approval-without-approvers', '8.1', c.ptr('spec', 'policies', group, field), `policies.${group}.${field}: requireApproval needs spec.approval.approvers`);
      }
    }
  }
}
