import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { ContractError, loadContract } from './index.ts';
import { limits } from './input.ts';

const run = promisify(execFile);
const minimal = { openapi: '3.0.3', info: { title: 'Example', version: '1' }, paths: {} };
const ok = { description: 'OK' };
const ref = ($ref: string) => ({ $ref });
const response = (schema: unknown) => ({ description: 'OK', content: { 'application/json': { schema } } });
const withSchema = (schema: unknown) => ({ ...minimal, paths: { '/test': { get: { responses: { '200': response(schema) } } } } });

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'contractguard-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return async (name: string, data: unknown) => {
    const path = join(dir, name);
    await writeFile(path, typeof data === 'string' ? data : JSON.stringify(data));
    return path;
  };
}

function errorOf(code: string, message?: RegExp) {
  return (error: unknown) => error instanceof ContractError && error.code === code && (!message || message.test(error.message));
}

test('inspects the original course operation and distinguishes the numeric and string schemas', async () => {
  for (const [version, type] of [['v1','integer'], ['v2','string']]) {
    const c = await loadContract('fixtures/sample/course-' + version + '.openapi.json');
    const [op] = c.operations;
    assert.equal(c.operations.length, 1);
    assert.equal(op.method, 'GET');
    assert.equal(op.path, '/courses/{courseId}');
    const credits = Object.entries(c.schemas).filter(([source]) => source.endsWith('/properties/credits'));
    assert.deepEqual(credits.map(([, value]) => value), [{ type }]);
    assert.equal(new Set(Object.values(c.references)).size, 1);
  }
});

test('loads YAML, resolves a nested JSON file, merges parameter overrides, and preserves recursion', async () => {
  const c = await loadContract('fixtures/parser/library.yaml');
  const book = 'models/book.json#/Book';
  const get = c.operations[0];
  assert.deepEqual(get.responses, {
    '200': { source: get.source + '/responses/200', description: 'Book details', content: { 'application/json': { schema: book } } }
  });
  assert.deepEqual(get.parameters, [
    { source: 'library.yaml#/paths/~1books~1%7Bisbn%7D/parameters/0', in: 'path', name: 'isbn', required: true,
      schema: 'library.yaml#/paths/~1books~1%7Bisbn%7D/parameters/0/schema' },
    { source: get.source + '/parameters/0', in: 'query', name: 'language', required: true, schema: get.source + '/parameters/0/schema' }
  ]);
  assert.deepEqual(c.schemas[book], { type: 'object', required: ['title'],
    properties: { sequel: book, title: book + '/properties/title' } });
  assert.equal(c.references[book + '/properties/sequel'], book);
});

test('equivalent YAML and JSON have the same model after accounting for their source name', async t => {
  const write = await fixture(t);
  const path = await write('input.yaml', [
    'openapi: 3.0.0', 'info: {version: "1", title: Example}', 'paths:',
    '  /test:', '    get:', '      responses:', '        "200": {description: OK}'
  ].join('\n'));
  const a = await loadContract(path);
  const json = await write('input.json', { ...minimal, openapi: '3.0.0', paths: { '/test': { get: {responses: { '200': ok }} } } });
  const b = await loadContract(json);
  assert.deepEqual(JSON.parse(JSON.stringify(a).replaceAll('input.yaml#','input.json#')), b);
});

test('normalization is deterministic and preserves omitted fields and literal example data', async t => {
  const write = await fixture(t);
  const build = (required: string[], properties: object) => withSchema({ type: 'object', properties, required,
    example: { $ref: 'literal example text', items: [2, 1] } });
  const file = await write('ordered.json', build(['b','a'], { b: { type: 'integer' }, a: { type: 'string', nullable: false } }));
  const first = JSON.stringify(await loadContract(file));
  await write('ordered.json', build(['a','b'], { a: { nullable: false, type: 'string' }, b: { type: 'integer' } }));
  assert.equal(JSON.stringify(await loadContract(file)), first);
  assert.match(first, /literal example text/);
});

test('resolves relative paths from the referring file, escaped pointers, and recursive cross-file edges', async t => {
  const write = await fixture(t);
  const path = await write('api.json', withSchema(ref('parts/start.yaml')));
  const dir = resolve(path, '..');
  await mkdir(join(dir, 'parts'));
  await write('parts/start.yaml', '$ref: "../shared.json#/a~1b~0c%20d"');
  await write('shared.json', { 'a/b~c d': { type: 'array', items: ref('parts/start.yaml') } });
  const c = await loadContract(path);
  const id = 'shared.json#/a~1b~0c%20d';
  assert.deepEqual(c.schemas[id], { type: 'array', items: id });
  assert.equal(c.references['parts/start.yaml#'], id);
  assert.equal(c.references[id + '/items'], 'parts/start.yaml#');
});

test('reusable request bodies, parameters, responses and Path Items retain their source identities', async t => {
  const write = await fixture(t);
  const path = await write('api.json', { ...minimal, components: {
    parameters: { Id: { name: 'id', in: 'query', schema: { type:'string' } } },
    requestBodies: { Form: { required: true, content: { 'text/plain': { schema: { type: 'string' } } } } },
    responses: { Done: ok }
  }, paths: { '/entries': ref('post.json') } });
  await write('post.json', { post: { parameters: [ref('api.json#/components/parameters/Id')],
    requestBody: ref('api.json#/components/requestBodies/Form'), responses: { '2XX': ref('api.json#/components/responses/Done') } } });
  const c = await loadContract(path);
  assert.equal(c.operations[0].source, 'post.json#/post');
  assert.deepEqual(c.operations[0].requestBody, { source: 'api.json#/components/requestBodies/Form', required: true,
    content: { 'text/plain': { schema: 'api.json#/components/requestBodies/Form/content/text~1plain/schema' } } });
  assert.deepEqual(c.operations[0].responses, { '2XX': { source: 'api.json#/components/responses/Done', description: 'OK' } });
});

test('rejects syntax errors, duplicate keys, unsupported YAML features, and newer OpenAPI versions', async t => {
  const write = await fixture(t);
  const cases = [
    ['broken.json','{"openapi":}', 'invalid'],
    ['yaml-in.json','{openapi: 3.0.3}', 'invalid'],
    ['duplicate.json','{"x":1,"\\u0078":2}', 'invalid'],
    ['duplicate.yaml','a: 2\na: 3', 'invalid'],
    ['stream.yaml','---\nfoo: 1\n---\nfoo: 2', 'invalid'],
    ['alias.yaml','a: &a [1]\nb: *a', 'unsupported'],
    ['tag.yaml','a: !custom example', 'unsupported'],
    ['version.yaml','%YAML 1.1\n---\na: yes', 'unsupported'],
    ['future.json',{ ...minimal, openapi: '3.1.0' }, 'unsupported'],
    ['number.json',{ ...minimal, openapi: 3 }, 'invalid'],
    ['array.json',[], 'invalid'], ['null.json',null, 'invalid'],
    ['format.txt','text', 'unsupported']
  ] as const;
  for (const [name, data, code] of cases) await assert.rejects(loadContract(await write(name, data)), errorOf(code), name);
});

test('rejects malformed operations and unsupported constructs at a source pointer', async t => {
  const write = await fixture(t);
  const p = { name: 'id', in: 'query', schema: { type: 'string' } };
  const cases = [
    [{ ...minimal, info: { title: 'missing version' } }, 'invalid', /info/],
    [{ ...minimal, paths: [] }, 'invalid', /paths/],
    [{ ...minimal, paths: { '/a': { get: {} } } }, 'invalid', /responses/],
    [{ ...minimal, paths: { '/a': { get: { responses: {} } } } }, 'invalid', /response/],
    [{ ...minimal, paths: { '/a': { get: { responses: { '999': ok } } } } }, 'invalid', /999/],
    [{ ...minimal, paths: { '/a/{id}': { get: { responses: { default: ok } } } } }, 'invalid', /Missing path parameter/],
    [{ ...minimal, paths: { '/a': { parameters: [p,p] } } }, 'invalid', /Duplicate parameter/],
    [{ ...minimal, paths: { '/a': { get: { security: [], responses: { default: ok } } } } }, 'unsupported', /security/],
    [withSchema({ type: 'array' }), 'invalid', /items/],
    [withSchema({ required: [3] }), 'invalid', /required/],
    [withSchema({ nullable: 'true' }), 'invalid', /nullable/],
    [withSchema({ allOf: [{}] }), 'unsupported', /allOf/]
  ] as const;
  for (const [data, code, message] of cases) {
    await assert.rejects(loadContract(await write('input.json', data)), errorOf(code, message));
  }
});

test('confines references and rejects missing or unresolvable targets explicitly', async t => {
  const write = await fixture(t);
  const refs = ['../outside.json', '%2e%2e/outside.json', 'https://example.com/a.json',
    'file:///outside.json', '/absolute.json', 'C:%5Cfile.json', '//example.com/a.json',
    '#invalid', '#/unknown', '#/paths/~2bad', '#/%zz', '#/constructor'];
  for (const value of refs) await assert.rejects(loadContract(await write('root.json', withSchema(ref(value)))), errorOf('reference'), value);
  const missing = await write('root.json', withSchema(ref('missing.yaml')));
  await assert.rejects(loadContract(missing), errorOf('io'));
  const cycle = await write('root.json', withSchema(ref('a.yaml')));
  await write('a.yaml', '$ref: b.yaml');
  await write('b.yaml', '$ref: a.yaml');
  await assert.rejects(loadContract(cycle), errorOf('reference', /cycle/));
});

test('the configured root permits a sibling file that the default root excludes', async t => {
  const write = await fixture(t);
  const base = resolve(await write('shared.json', { type: 'integer' }), '..');
  const dir = join(base, 'inside');
  await mkdir(dir);
  const path = await write('inside/api.json', withSchema(ref('../shared.json')));
  await assert.rejects(loadContract(path), errorOf('reference', /outside/));
  assert.deepEqual((await loadContract(path, { root: base })).schemas['shared.json#'], { type: 'integer' });
});

test('canonical paths keep a directory link within the selected root boundary', async t => {
  const write = await fixture(t);
  const base = resolve(await write('root.json', minimal), '..');
  const dir = join(base, 'inside');
  const outside = join(base, 'outside');
  await mkdir(dir);
  await mkdir(outside);
  await write('outside/shared.json', { type: 'integer' });
  const path = await write('inside/api.json', withSchema(ref('link/shared.json')));
  try { await symlink(outside, join(dir, 'link'), 'junction'); }
  catch (error) {
    if (error instanceof Error && 'code' in error && ['EPERM','EACCES'].includes(String(error.code))) {
      return t.skip('OS permissions prevent creating a directory link');
    }
    throw error;
  }
  await assert.rejects(loadContract(path), errorOf('reference', /outside/));
  assert.ok((await loadContract(path, { root: base })).schemas['outside/shared.json#']);
});

test('caps bytes, nesting and the number of referenced documents', async t => {
  const write = await fixture(t);
  await assert.rejects(loadContract(await write('long.yaml', ' '.repeat(limits.fileBytes + 1))), errorOf('limit', /byte/));
  await assert.rejects(loadContract(await write('deep.json', '['.repeat(70) + 'null' + ']'.repeat(70))), errorOf('limit', /nest/));
  const root = await write('root.json', withSchema(ref('0.json')));
  for (let i = 0; i < limits.files; i++) await write(i + '.json', ref((i + 1) + '.json'));
  await assert.rejects(loadContract(root), errorOf('limit', /count/));
});

test('bounds aggregate bytes, total nodes and the wall-clock deadline', async t => {
  const write = await fixture(t);
  const body = JSON.stringify({ description: 'x'.repeat(limits.fileBytes - 70) });
  const properties: Record<string, unknown> = {};
  for (let i = 0; i < 5; i++) {
    const name = i + '.json';
    // One string consumes bytes without also exhausting the node limit.
    await write(name, body);
    properties['field' + i] = ref(name);
  }
  const path = await write('budget.json', withSchema({ properties }));
  await assert.rejects(loadContract(path), errorOf('limit', /byte/));
  await assert.rejects(loadContract(await write('wide.json', Array(limits.nodes + 1).fill(0))), errorOf('limit'));
  await assert.rejects(loadContract(path, { timeoutMs: 1 }), errorOf('limit', /time/));
});

test('inspection command writes JSON on success and reports a failed input on stderr with exit 2', async t => {
  const write = await fixture(t);
  const script = resolve('packages/contracts/inspect.ts');
  const { stdout } = await run(process.execPath, [script, 'fixtures/parser/library.yaml', '--root', 'fixtures/parser']);
  assert.equal(JSON.parse(stdout).operations[0].operationId, 'getBook');
  const invalid = await write('invalid.json', '{');
  await assert.rejects(run(process.execPath, [script, invalid]), (error: unknown) =>
    error instanceof Error && 'code' in error && error.code === 2 && 'stdout' in error && error.stdout === '' &&
    'stderr' in error && /invalid:.*Malformed JSON/.test(String(error.stderr)));
});
