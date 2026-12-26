import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { API_VERSION, API_VERSIONS, KNOWN_PROFILES, UsageError, migrateToV1, migrateToV1alpha3, migrateToV1alpha4, migrateToV1alpha5, provenance, schema, schemas, validateManifest, validateText } from '../src/index.js';
import { parse as parseFirst, stringify } from 'yaml';

const VALID = `apiVersion: awp.agenticworkflowprotocol.org/v1alpha1
kind: Workflow
metadata:
  name: hello
  version: 0.1.0
  owner:
    team: example-team
  classification: internal
spec:
  agents:
    - id: helper
      model:
        provider: example-provider
        name: example-model
  workflow:
    - id: greet
      agent: helper
`;

test('a valid manifest has no errors and carries kind, name and version', () => {
  const { file, documents } = validateText(VALID, { file: 'hello.yaml' });
  assert.equal(file, 'hello.yaml');
  assert.equal(documents.length, 1);
  assert.deepEqual({ ...documents[0], diagnostics: undefined }, { document: 0, kind: 'Workflow', name: 'hello', version: '0.1.0', awp: 'v1alpha1', valid: true, diagnostics: undefined });
});

const V2 = VALID.replace('awp.agenticworkflowprotocol.org/v1alpha1', 'awp.agenticworkflowprotocol.org/v1alpha2');
const ITERATING = `${V2.trimEnd()}
      dependsOn: []
      forEach:
        items: "\${{ inputs.files }}"
        maxItems: 10
`;

test('each document is validated against the schema of its own apiVersion', () => {
  assert.deepEqual(API_VERSIONS, ['v1alpha1', 'v1alpha2', 'v1alpha3', 'v1alpha4', 'v1alpha5', 'v1']);
  assert.equal(validateText(V2).documents[0].awp, 'v1alpha2');
  assert.equal(validateText(V2).documents[0].valid, true);
  // A document in the layout of the current version with an unsupported apiVersion: only the version is wrong.
  const current = stringify(migrateToV1(parseFirst(VALID)).document);
  assert.ok(current.includes('awp.agenticworkflowprotocol.org/v1\n'));
  const unknown = validateText(current.replace('awp.agenticworkflowprotocol.org/v1\n', 'awp.agenticworkflowprotocol.org/v9\n')).documents[0];
  assert.equal(unknown.awp, 'v1', 'an unsupported version is checked against the current version');
  assert.deepEqual(unknown.diagnostics.map((d) => [d.code, d.path]), [['schema.const', '/apiVersion']]);
});

test('forEach is a v1alpha2 field: accepted there, an unknown field in v1alpha1', () => {
  const withInput = ITERATING.replace('spec:\n', 'spec:\n  inputs:\n    - name: files\n      type: array\n      required: true\n');
  const v2 = validateText(withInput).documents[0];
  assert.deepEqual(v2.diagnostics.filter((d) => d.severity === 'error'), []);
  const v1 = validateText(withInput.replace('/v1alpha2', '/v1alpha1')).documents[0];
  assert.equal(v1.valid, false);
  assert.ok(v1.diagnostics.some((d) => d.code === 'schema.additionalProperties' && d.path.endsWith('/forEach')));
});

test('extension fields are accepted, unknown fields are rejected with position', () => {
  const ext = VALID.replace('      agent: helper\n', '      agent: helper\n      x-example-note: hi\n');
  assert.equal(validateText(ext).documents[0].valid, true);
  const unknown = VALID.replace('      agent: helper\n', '      agent: helper\n      note: hi\n');
  const [doc] = validateText(unknown, { file: 'w.yaml' }).documents;
  assert.equal(doc.valid, false);
  assert.deepEqual(doc.diagnostics[0], {
    severity: 'error', code: 'schema.additionalProperties', message: 'must NOT have additional properties',
    path: '/spec/workflow/0/note', document: 0, source: { file: 'w.yaml', line: 18, column: 13 },
  });
});

test('semantic errors carry the specification section', () => {
  const broken = VALID.replace('      agent: helper\n', '      agent: helper\n      dependsOn: [ghost]\n');
  const d = validateText(broken).documents[0].diagnostics.find((x) => x.severity === 'error');
  assert.equal(d.code, 'dependsOn.unknown-step');
  assert.equal(d.section, '5.6.3');
  assert.equal(d.path, '/spec/workflow/0/dependsOn/0');
});

test('fields of unselected profiles are rejected', () => {
  const mcp = VALID.replace('spec:\n', 'spec:\n  mcpServers:\n    - name: git\n      transport: streamable-http\n      url: https://git.example.com/mcp\n');
  assert.equal(validateText(mcp, { profiles: ['core', 'mcp'] }).documents[0].valid, true);
  const codes = validateText(mcp, { profiles: 'core' }).documents[0].diagnostics.map((d) => d.code);
  assert.ok(codes.includes('profile.unsupported'));
});

test('multi-document files and YAML restrictions', () => {
  const two = `${VALID}---\n${VALID.replace('name: hello', 'name: second')}`;
  const { documents } = validateText(two);
  assert.deepEqual(documents.map((d) => [d.document, d.name, d.valid]), [[0, 'hello', true], [1, 'second', true]]);
  const tagged = validateText('a: !custom x\n').documents[0];
  assert.equal(tagged.diagnostics[0].code, 'yaml.custom-tag');
  assert.equal(validateText('').documents[0].diagnostics[0].code, 'yaml.empty');
  assert.equal(validateText('a: 1\na: 2\n').documents[0].diagnostics[0].code, 'yaml.parse-error');
});

test('validateManifest checks parsed values without positions', () => {
  const r = validateManifest({ apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha1', kind: 'Workflow' });
  assert.equal(r.valid, false);
  assert.ok(r.diagnostics.every((d) => d.source === undefined && d.code.startsWith('schema.')));
});

test('unknown profiles are a usage error', () => {
  assert.throws(() => validateText(VALID, { profiles: ['core', 'nope'] }), UsageError);
  assert.throws(() => validateManifest({}, { profiles: [] }), UsageError);
});

test('schema, profiles and provenance are exported', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.deepEqual(KNOWN_PROFILES, ['core', 'governance', 'audit', 'security', 'mcp', 'a2a', 'interaction', 'http']);
  assert.equal(schema.$id, 'https://agenticworkflowprotocol.org/schema/awp.v1.json', 'the default schema is the current version');
  assert.equal(API_VERSION, 'v1');
  assert.match(provenance.source.commit, /^[0-9a-f]{40}$/);
});

test('v1alpha3: governance fields in spec, forEach as in v1alpha2, migration from v1alpha2', () => {
  const withInput = ITERATING.replace('spec:\n', 'spec:\n  inputs:\n    - name: files\n      type: array\n      required: true\n');
  const { document, notes } = migrateToV1alpha3(parseFirst(withInput));
  assert.deepEqual(notes, []);
  assert.equal(document.apiVersion, 'awp.agenticworkflowprotocol.org/v1alpha3');
  assert.equal(document.spec.version, '0.1.0');
  assert.equal(document.metadata.version, undefined);
  const v3 = validateText(stringify(document)).documents[0];
  assert.equal(v3.awp, 'v1alpha3');
  assert.equal(v3.version, '0.1.0', 'the version comes from spec in v1alpha3');
  assert.deepEqual(v3.diagnostics.filter((d) => d.severity === 'error'), []);
  assert.ok(schemas.v1alpha3.$defs.ForEach, 'v1alpha3 has step iteration');
  // v1alpha1 layout is rejected in v1alpha3: version belongs to spec there.
  const oldLayout = validateText(withInput.replace('/v1alpha2', '/v1alpha3')).documents[0];
  assert.equal(oldLayout.valid, false);
});

test('v1alpha4: when conditions and workflow steps, migration from every older version', () => {
  for (const source of [VALID, V2, stringify(migrateToV1alpha3(parseFirst(VALID)).document)]) {
    const { document } = migrateToV1alpha4(parseFirst(source));
    assert.equal(document.apiVersion, 'awp.agenticworkflowprotocol.org/v1alpha4');
    const v4 = validateText(stringify(document)).documents[0];
    assert.equal(v4.awp, 'v1alpha4');
    assert.equal(v4.version, '0.1.0', 'the version comes from spec in v1alpha4');
    assert.deepEqual(v4.diagnostics.filter((d) => d.severity === 'error'), []);
  }
  const base = migrateToV1alpha4(parseFirst(VALID)).document;
  const withSteps = structuredClone(base);
  withSteps.spec.workflow[0].outputs = [{ name: 'affected' }];
  withSteps.spec.workflow.push(
    { id: 'fix', type: 'workflow', dependsOn: ['greet'], when: 'steps.greet.outputs.affected == true', workflow: { ref: 'cve-fixer', version: '^0.5.0', wait: true } },
  );
  const ok = validateText(stringify(withSteps)).documents[0];
  assert.deepEqual(ok.diagnostics.filter((d) => d.severity === 'error'), []);
  const notDependency = structuredClone(withSteps);
  notDependency.spec.workflow[1].dependsOn = [];
  const bad = validateText(stringify(notDependency)).documents[0];
  assert.ok(bad.diagnostics.some((d) => d.code === 'when.not-a-dependency' && d.path === '/spec/workflow/1/when'));
  // when is a v1alpha4 field: the same step is rejected in v1alpha3.
  const inV3 = validateText(stringify({ ...withSteps, apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha3' })).documents[0];
  assert.equal(inV3.valid, false);
  assert.ok(schemas.v1alpha4.$id.endsWith('awp.v1alpha4.json'));
});

test('v1alpha5: tool steps with schemas, model references, match expressions, migration from every older version', () => {
  for (const source of [VALID, V2, stringify(migrateToV1alpha3(parseFirst(VALID)).document), stringify(migrateToV1alpha4(parseFirst(VALID)).document)]) {
    const { document } = migrateToV1alpha5(parseFirst(source));
    assert.equal(document.apiVersion, 'awp.agenticworkflowprotocol.org/v1alpha5');
    const v5 = validateText(stringify(document)).documents[0];
    assert.equal(v5.awp, 'v1alpha5');
    assert.deepEqual(v5.diagnostics.filter((d) => d.severity === 'error'), []);
  }
  const errorsOf = (manifest) => validateText(stringify(manifest)).documents[0].diagnostics.filter((d) => d.severity === 'error').map((d) => [d.code, d.path]);

  // A tool step reads, an agent without tools rewrites, a tool step writes.
  const flow = migrateToV1alpha5(parseFirst(VALID)).document;
  flow.spec.mcpServers = [{ name: 'jira', transport: 'streamable-http', url: 'https://mcp.example.com/jira' }];
  flow.spec.schemas = { Update: { type: 'object', required: ['summary'], additionalProperties: false, properties: { summary: { type: 'string', maxLength: 255 } } } };
  const agent = flow.spec.agents[0].id;
  flow.spec.workflow = [
    { id: 'read', type: 'tool', tool: { server: 'jira', name: 'getTicket' }, args: { id: 'ABC-1' }, outputs: [{ name: 'ticket' }] },
    { id: 'optimize', agent, dependsOn: ['read'], task: 'Improve: ${{ steps.read.outputs.ticket }}', outputs: [{ name: 'update', schema: { $ref: '#/spec/schemas/Update' } }] },
    { id: 'write', type: 'tool', dependsOn: ['optimize'], tool: { server: 'jira', name: 'writeTicket' }, args: { id: 'ABC-1', summary: '${{ steps.optimize.outputs.update.summary }}' } },
  ];
  assert.deepEqual(errorsOf(flow), []);
  const outsideSchema = structuredClone(flow);
  outsideSchema.spec.workflow[2].args.summary = '${{ steps.optimize.outputs.update.title }}';
  assert.deepEqual(errorsOf(outsideSchema), [['expr.field-not-in-schema', '/spec/workflow/2/args/summary']]);
  const withModelCall = structuredClone(flow);
  withModelCall.spec.workflow[0].task = 'Read the ticket.';
  assert.ok(errorsOf(withModelCall).some(([code, path]) => code === 'schema.not' && path === '/spec/workflow/0'), 'a tool step has no task');
  // Tool steps are a v1alpha5 field: the same manifest is rejected in v1alpha4.
  assert.equal(validateText(stringify({ ...flow, apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha4' })).documents[0].valid, false);

  // Policy syntax and durations of v1alpha4 are converted, not accepted as they are.
  const policy = { apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha4', kind: 'Policy', metadata: { name: 'p' }, spec: { version: '1.0.0', owner: { team: 't' }, rules: [{ id: 'r', when: { action: { equals: 'git.push' }, 'risk.level': { gte: 'high' } }, effect: 'deny' }] } };
  assert.equal(validateText(stringify({ ...policy, apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha5' })).documents[0].valid, false);
  const migrated = migrateToV1alpha5(policy).document;
  assert.deepEqual(migrated.spec.rules[0].when, [{ key: 'action', operator: 'in', values: ['git.push'] }, { key: 'risk.level', operator: 'gte', values: ['high'] }]);
  assert.deepEqual(errorsOf(migrated), []);
  const old = migrateToV1alpha4(parseFirst(VALID)).document;
  old.spec.workflow[0].timeout = '1w2d';
  old.spec.audit = { retention: { duration: '36h' } };
  old.spec.policies = { git: { allowPush: true, allowForcePush: false }, merge: { allow: false } };
  const { document: converted, notes } = migrateToV1alpha5(old);
  assert.equal(converted.spec.workflow[0].timeout, '216h');
  assert.deepEqual(converted.spec.audit, { retention: { days: 2 } });
  assert.deepEqual(converted.spec.policies, { git: { forcePush: 'deny', merge: 'deny' } });
  assert.equal(notes.length, 2, 'the removed shorthand and the rounded retention are reported');
  assert.deepEqual(errorsOf(converted), []);

  // Kind Model and the security pin of references.
  const model = { apiVersion: 'awp.agenticworkflowprotocol.org/v1alpha5', kind: 'Model', metadata: { name: 'small' }, spec: { version: '1.0.0', owner: { team: 't' }, provider: 'p', name: 'n', limits: { maxOutputTokens: 100 }, defaults: { maxOutputTokens: 200 } } };
  assert.deepEqual(errorsOf(model), [['model.limits-exceeded', '/spec/defaults/maxOutputTokens']]);
  const byName = structuredClone(flow);
  byName.spec.agents.push({ id: 'shared', ref: { name: 'shared-agent' } });
  assert.deepEqual(errorsOf(byName), [['security.reference-pin', '/spec/agents/1/ref']]);
  const core = validateText(stringify(byName), { profiles: ['core', 'governance', 'mcp'] }).documents[0];
  assert.deepEqual(core.diagnostics.filter((d) => d.severity === 'error'), [], 'outside the security profile a reference needs only a name');
  assert.ok(schemas.v1alpha5.$defs.ModelManifest && schemas.v1alpha5.$defs.ToolCall);
});

test('v1: the stable version has the content of v1alpha5, migration from every alpha version', () => {
  const v5 = migrateToV1alpha5(parseFirst(VALID)).document;
  for (const source of [parseFirst(VALID), parseFirst(V2), migrateToV1alpha3(parseFirst(VALID)).document, migrateToV1alpha4(parseFirst(VALID)).document, v5]) {
    const { document } = migrateToV1(source);
    assert.equal(document.apiVersion, 'awp.agenticworkflowprotocol.org/v1');
    const result = validateText(stringify(document)).documents[0];
    assert.equal(result.awp, 'v1');
    assert.deepEqual(result.diagnostics.filter((d) => d.severity === 'error'), []);
  }
  assert.deepEqual({ ...migrateToV1(v5).document, apiVersion: v5.apiVersion }, v5, 'from v1alpha5 only apiVersion changes');
  assert.throws(() => migrateToV1(migrateToV1(v5).document), /alpha version/);
  // The same rules as v1alpha5: a tool step with a task is rejected, field access needs a schema.
  const flow = migrateToV1(v5).document;
  flow.spec.workflow = [
    { id: 'read', type: 'tool', tool: { name: 'http' }, args: { url: 'https://example.com' }, outputs: [{ name: 'body' }] },
    { id: 'use', agent: flow.spec.agents[0].id, dependsOn: ['read'], task: 'Use ${{ steps.read.outputs.body.title }}' },
  ];
  const codes = validateText(stringify(flow)).documents[0].diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
  assert.deepEqual(codes, ['expr.field-access-without-schema']);
  // Apart from $id, title, description, the apiVersion constants and the additions to v1
  // (spec 14.6: HTTP APIs) the two schemas are the same.
  const normalised = (s) => {
    const copy = structuredClone(s);
    delete copy.$defs.HttpApi;
    delete copy.$defs.HttpOperation;
    delete copy.$defs.WorkflowSpec.properties.httpApis;
    copy.$defs.ToolCall.description = '';
    copy.$defs.ToolCall.properties.server.description = '';
    return JSON.stringify(copy).replaceAll('v1alpha5', 'v1');
  };
  assert.equal(normalised(schemas.v1alpha5), normalised(schemas.v1));
});

test('v1 HTTP APIs: a tool step calls a declared REST operation, the URL grammar is narrow', () => {
  const example = readFileSync(new URL('../vendor/awp/spec/v1/examples/ticket-optimizer-http.workflow.yaml', import.meta.url), 'utf8');
  const errors = (text, options) => validateText(text, options).documents[0].diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
  assert.deepEqual(errors(example), []);
  assert.deepEqual(errors(example, { profiles: ['core', 'governance', 'audit', 'security', 'mcp'] }).filter((c) => c !== 'profile.unsupported'), []);
  assert.ok(errors(example, { profiles: ['core', 'governance', 'audit', 'security', 'mcp'] }).includes('profile.unsupported'));
  assert.deepEqual(errors(example.replace('name: getTicket\n      args:', 'name: deleteTicket\n      args:')), ['http.operation-unknown']);
  assert.deepEqual(errors(example.replace('fields: summary,description', 'expand: all')), ['http.argument-unknown']);
  assert.deepEqual(errors(example.replace('https://tickets.example.com/rest/api/3', 'https://tickets.example.com/rest/%2e%2e/admin')), ['schema.pattern']);
  assert.deepEqual(errors(example.replace('https://tickets.example.com/rest/api/3', 'https://169.254.169.254/latest')), ['schema.pattern']);
  assert.deepEqual(errors(example.replace('path: /issue/{id}\n          query', 'path: /issue/../{id}\n          query')), ['http.path-invalid']);
  // The alpha versions do not have the field.
  assert.ok(errors(example.replace('/v1\n', '/v1alpha5\n')).includes('schema.additionalProperties'));
});
