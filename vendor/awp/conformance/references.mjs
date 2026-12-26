// Semantic rule for references in v1alpha5 (spec 3.13 rule 4): under the security profile,
// references to behaviour that authors write carry a version or a digest.

const EXACT_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

const pinned = reference => reference.version !== undefined || reference.digest !== undefined;

function unpinned(c, path, what) {
  c.err('security.reference-pin', '3.13', path, `${what} MUST carry a version or a digest under the security profile`);
}

/** References of an agent entry or of an Agent manifest. `base` points to the object. */
export function checkAgentReferencePins(agent, base, c) {
  if (agent.ref && !pinned(agent.ref)) unpinned(c, c.ptr(...base, 'ref'), 'an agent reference');
  if (agent.promptRef && !pinned(agent.promptRef)) unpinned(c, c.ptr(...base, 'promptRef'), 'a prompt reference');
}

/** The child of a workflow step: an exact version or a digest; a range alone is not a pin. */
export function checkWorkflowStepPin(step, base, c) {
  const call = step.workflow;
  if (!call || call.digest !== undefined) return;
  if (typeof call.version !== 'string' || !EXACT_VERSION_RE.test(call.version)) {
    c.err('security.reference-pin', '5.6.6', c.ptr(...base, 'workflow'), 'a workflow step MUST carry an exact version or a digest under the security profile; a range is not a pin');
  }
}
