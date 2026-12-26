// Semantic rules for models in v1alpha5: the model object of an agent (spec 5.4.3) and the kind
// Model (spec 6.1).

const INLINE_FIELDS = ['provider', 'name', 'version', 'region', 'approval', 'riskClassification', 'evaluation', 'allowedUseCases'];

/**
 * 5.4.3: a model object is inline or a reference, never both.
 * @param {object} model
 * @param {(string|number)[]} base pointer parts of the model object
 * @param {{err: Function, ptr: Function}} c
 */
export function checkModelObject(model, base, c) {
  if (model.ref === undefined) {
    if (model.profile !== undefined) c.err('model.profile-without-ref', '5.4.3', c.ptr(...base, 'profile'), 'profile selects a profile of a referenced Model and is only allowed with ref');
    return;
  }
  for (const field of INLINE_FIELDS) {
    if (model[field] !== undefined) c.err('model.ref-with-inline-fields', '5.4.3', c.ptr(...base, field), `a model object with ref MUST NOT contain ${field}; it comes from the Model`);
  }
}

/** 7.4: requirements.modelRef demands a reference in every model object of the workflow. */
export function checkModelRefRequirement(spec, c) {
  if (spec.modelPolicy?.requirements?.modelRef !== true) return;
  (spec.agents ?? []).forEach((agent, i) => {
    if (agent.model && agent.model.ref === undefined) {
      c.err('model.ref-required', '7.4', c.ptr('spec', 'agents', i, 'model'), 'modelPolicy.requirements.modelRef is true: the model MUST be a reference to a Model manifest');
    }
  });
}

/** 6.1: defaults and profiles of a Model respect its limits. */
export function checkModelManifest(spec, c) {
  const limit = spec.limits?.maxOutputTokens;
  if (limit === undefined) return;
  const sets = [[['spec', 'defaults'], spec.defaults], ...Object.entries(spec.profiles ?? {}).map(([name, set]) => [['spec', 'profiles', name], set])];
  for (const [base, set] of sets) {
    if (set?.maxOutputTokens > limit) {
      c.err('model.limits-exceeded', '6.1', c.ptr(...base, 'maxOutputTokens'), `maxOutputTokens (${set.maxOutputTokens}) exceeds limits.maxOutputTokens (${limit})`);
    }
  }
}
