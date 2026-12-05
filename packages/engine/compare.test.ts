import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { compareFiles } from './compare.ts';
import type { Report } from './report.ts';

const sample = 'fixtures/sample/course-';
const base = 'fixtures/comparison/readings-v1.yaml';
const control = 'fixtures/comparison/readings-compatible.yaml';
const removed = 'fixtures/comparison/readings-removed.yaml';
const invalid = 'fixtures/comparison/invalid.yaml';
const run = promisify(execFile);
const doc = (paths: object) => ({ openapi: '3.0.3', info: {title:'Test', version:'1'}, paths });
const media = (schema: object) => ({ 'application/json': { schema } });
const response = (schema: object) => ({ description:'OK', content:media(schema) });
const operation = (schema: object) => ({ responses: { '200': response(schema) } });
const output = (schema: object) => doc({ '/items': { get: operation(schema) } });
const input = (schema: object) => doc({ '/items': { post: { requestBody:{ content:media(schema) }, ...operation({type:'string'}) } } });
const obj = (properties: object, required: string[] = [], extra = true) => ({
  type:'object', properties, ...(required.length ? {required} : {}), additionalProperties:extra
});
const rules = (r: Report) => r.findings.map(f => f.ruleId).sort();

async function workspace(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(),'contractguard-engine-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const file = async (name: string, data: unknown) => {
    const path = join(dir,name);
    await writeFile(path,JSON.stringify(data));
    return path;
  };
  const pair = async (a: unknown,b: unknown) => compareFiles(await file('old.json',a),await file('new.json',b));
  return { dir,file,pair };
}

test('the course break has operation-level evidence, a stable fingerprint and one blocking finding', async () => {
  const a = sample + 'v1.openapi.json', b = sample + 'v2.openapi.json';
  const report = await compareFiles(a,b);
  assert.equal(report.exitCode,1);
  assert.equal(report.analysis,'complete');
  assert.equal(report.compatibility,'breaking');
  assert.equal(report.decision,'fail');
  assert.deepEqual(rules(report),['CG014']);
  const [f] = report.findings;
  assert.equal(f.operation,'GET /courses/{courseId}');
  assert.equal(f.location,'/responses/200/content/application~1json/schema/properties/credits');
  assert.deepEqual(f.before,{type:'integer'});
  assert.deepEqual(f.after,{type:'string'});
  assert.match(f.schemaSources!.new!,/course-v2\.openapi\.json#.*\/properties\/credits$/);
  assert.match(f.fingerprint,/^[a-f0-9]{64}$/);
  assert.deepEqual(await compareFiles(a,b),report);
});

test('a wider request, narrower response, optional parameter and new endpoint are compatible', async () => {
  const r = await compareFiles(base,control);
  assert.equal(r.exitCode,0);
  assert.deepEqual(r.findings,[]);
  assert.equal(r.coverage.matchedOperations,1);
  assert.equal(r.coverage.newOperations,2);
  const reverse = await compareFiles(control,base);
  assert.ok(rules(reverse).includes('CG008'));
  assert.ok(rules(reverse).includes('CG014'));
});

test('separates removing a path from removing a method on an existing path', async t => {
  assert.deepEqual(rules(await compareFiles(base,removed)),['CG001']);
  const {pair} = await workspace(t);
  const p = operation({});
  const r = await pair(doc({'/a':{get:p,post:p},'/b':{get:p}}),doc({'/a':{get:p},'/b':{}}));
  assert.deepEqual(r.findings.map(f => [f.ruleId,f.operation]),[['CG002','GET /b'],['CG002','POST /a']]);
});

test('required request parameters and body presence break old calls, including header case overrides', async t => {
  const {pair} = await workspace(t);
  const param = (name: string, required: boolean) => ({ in:'header',name,required,schema:{type:'string'} });
  const make = (parameters: object[],required: boolean) => doc({'/x':{post:{
    parameters, requestBody:{required,content:media({type:'string'})}, ...operation({})}}});
  const r = await pair(make([param('X-Key',false)],false),make([param('x-key',true),param('X-Region',true)],true));
  assert.deepEqual(rules(r),['CG003','CG004','CG005']);
  assert.equal(r.exitCode,1);
});

test('applies enum inclusion and nullability in opposite directions', async t => {
  const {pair} = await workspace(t);
  const small = {type:'string',enum:['a']}, big = {type:'string',enum:['a','b']};
  assert.deepEqual(rules(await pair(input(big),input(small))),['CG009']);
  assert.deepEqual(rules(await pair(output(small),output(big))),['CG015']);
  assert.equal((await pair(output(big),output(small))).exitCode,0);
  assert.equal((await pair(input(small),input(big))).exitCode,0);
  const integer = {type:'integer'}, nullable = { ...integer,nullable:true };
  assert.deepEqual(rules(await pair(output(integer),output(nullable))),['CG016']);
  assert.deepEqual(rules(await pair(input(nullable),input(integer))),['CG011']);
  assert.equal((await pair(output(integer),output({type:'number',enum:[1,2]}))).exitCode,0);
});

test('compares required keys, open/closed objects, and directional read/write properties', async t => {
  const {pair} = await workspace(t);
  const fields = { id:{type:'integer'} };
  assert.deepEqual(rules(await pair(output(obj(fields,['id'])),output(obj({})))),['CG012']);
  assert.deepEqual(rules(await pair(output(obj(fields,['id'])),output(obj(fields)))),['CG013']);
  assert.deepEqual(rules(await pair(input(obj({})),input(obj(fields,['id'])))),['CG006']);
  assert.deepEqual(rules(await pair(input(obj(fields)),input(obj(fields,['id'])))),['CG007']);
  assert.deepEqual(rules(await pair(input(obj({})),input(obj({},[],false)))),['CG023']);
  assert.equal((await pair(output(obj({})),output(obj(fields)))).exitCode,0);
  assert.deepEqual(rules(await pair(output(obj({},[],false)),output(obj(fields,[],false)))),['CG023']);
  assert.equal((await pair(input(obj({})),input(obj({id:{type:'integer',readOnly:true}},['id'])))).exitCode,0);
  // With both objects closed, an ignored read-only input remains absent in both versions.
  assert.equal((await pair(input(obj({},[],false)),input(obj({id:{type:'integer',readOnly:true}},['id'],false)))).exitCode,0);
  assert.equal((await pair(output(obj({pin:{type:'string',writeOnly:true}},['pin'],false)),output(obj({},[],false)))).exitCode,0);
});

test('uses ref targets and array items, terminates cycles, and retains distinct use-site locations', async t => {
  const {pair,file,dir} = await workspace(t);
  assert.equal((await compareFiles('fixtures/parser/library.yaml','fixtures/parser/library.yaml')).exitCode,0);
  const tree = (type: string) => ({ ...output({type:'array',items:{$ref:'#/components/schemas/Tree'}}),
    components:{schemas:{Tree:obj({label:{type},left:{$ref:'#/components/schemas/Tree'},right:{$ref:'#/components/schemas/Tree'}})}} });
  const r = await pair(tree('string'),tree('integer'));
  assert.deepEqual(rules(r),['CG014']);
  assert.match(r.findings[0].location,/schema\/items\/properties\/label$/);
  const path = await file('root.json',output({$ref:'shared.json'}));
  await file('shared.json',{type:'string'});
  const first = await compareFiles(path,path);
  await writeFile(join(dir,'shared.json'),'{"type":"string","description":"changed bytes"}');
  const second = await compareFiles(path,path);
  assert.equal(first.inputs.old.files.length,2);
  assert.notEqual(first.inputs.old.sha256,second.inputs.old.sha256);
});

test('preserves distinct locations for repeated nonrecursive refs and escapes JSON Pointer keys', async t => {
  const {pair} = await workspace(t);
  const d = (type: string) => ({...output(obj({'a/b':{$ref:'#/components/schemas/V'},'~b':{$ref:'#/components/schemas/V'}})),
    components:{schemas:{V:{type}}}});
  const r = await pair(d('string'),d('integer'));
  assert.deepEqual(r.findings.map(f=>f.location.split('/').pop()),['a~1b','~0b']);
  assert.equal(new Set(r.findings.map(f=>f.fingerprint)).size,2);
});

test('uses effective response status and media ranges and surfaces SDK-only changes', async t => {
  const {pair} = await workspace(t);
  const spec = (responses: object) => doc({'/jobs':{get:{responses}}});
  const plain = (type: string) => ({description:'OK',content:{[type]:{schema:{type:'string'}}}});
  const r = await pair(spec({'2XX':plain('application/*'),default:plain('*/*')}),
    spec({'201':plain('application/json'),'404':plain('text/plain')}));
  assert.equal(r.exitCode,0);
  assert.deepEqual(rules(await pair(spec({'200':plain('text/plain')}),spec({'200':plain('application/json'),'201':plain('text/plain')}))),['CG020','CG021']);
  const endpoint = (key: string,operationId: string) => doc({['/jobs/{'+key+'}']:{get:{operationId,
    parameters:[{in:'path',name:key,required:true,schema:{type:'string'}}],...operation({})}}});
  const rename = await pair(endpoint('id','getJob'),endpoint('jobId','findJob'));
  assert.equal(rename.exitCode,0);
  assert.deepEqual(rules(rename),['SDK001','SDK002']);
});

test('preserves known breaks alongside an unresolved comparison and avoids unreachable counterexamples', async t => {
  const {pair} = await workspace(t);
  const old = doc({'/gone':{get:operation({})},'/keep':{get:operation({type:'string',pattern:'a'})}});
  const next = doc({'/keep':{get:operation({type:'string',pattern:'b'})}});
  const r = await pair(old,next);
  assert.deepEqual([r.analysis,r.compatibility,r.decision,r.exitCode],['partial','breaking','incomplete',2]);
  assert.deepEqual(rules(r),['CG001']);
  assert.match(r.diagnostics[0].message,/pattern/);
  const array = (type: string) => output({type:'array',maxItems:0,items:{type}});
  const empty = await pair(array('string'),array('integer'));
  assert.equal(empty.exitCode,2);
  assert.equal(empty.findings.length,0);
});

test('CLI returns 0, 1, 2 and emits machine-readable errors and reproducible reports', async t => {
  const {dir,file} = await workspace(t);
  async function cli(...args: string[]) {
    try { return { code:0,...await run(process.execPath,['apps/cli/contractguard.ts',...args]) }; }
    catch (e) { return e as {code:number;stdout:string;stderr:string}; }
  }
  assert.match((await cli(base,control)).stdout,/compatible/);
  const broken = await cli(base,removed,'--format','json');
  assert.equal(broken.code,1);
  assert.equal(JSON.parse(broken.stdout).findings[0].ruleId,'CG001');
  const target = join(dir,'report.json');
  assert.equal((await cli(base,removed,'--format','json','--output',target)).code,1);
  assert.equal(await readFile(target,'utf8'),broken.stdout);
  const bad = await cli(invalid,control,'--format','json');
  assert.equal(bad.code,2);
  assert.equal(JSON.parse(bad.stdout).analysis,'invalid');
  const unsupported = await cli(await file('future.json',{...doc({}),openapi:'3.1.0'}),base,'--format','json');
  assert.equal(JSON.parse(unsupported.stdout).compatibility,'unknown');
  assert.equal(unsupported.code,2);
  const missing = await cli(join(dir,'missing.json'),base,'--format','json');
  assert.equal(JSON.parse(missing.stdout).analysis,'error');
  assert.equal((await cli(base)).code,2);
  const inputPath = await file('protected.json',doc({}));
  const original = await readFile(inputPath,'utf8');
  assert.equal((await cli(inputPath,removed,'--output',inputPath)).code,2);
  assert.equal(await readFile(inputPath,'utf8'),original);
});

test('detects a removed request media type and uses exact status overrides within a range', async t => {
  const {pair} = await workspace(t);
  const body = (key: string) => doc({'/r':{post:{...operation({}),requestBody:{content:{[key]:{}}}}}});
  const changed = await pair(body('application/*'),body('application/json'));
  assert.deepEqual(rules(changed),['CG019']);
  const spec = (responses: object) => doc({'/r':{get:{responses}}});
  const status = await pair(spec({'2XX':response({type:'string'}),'201':response({type:'integer'})}),
    spec({'2XX':response({type:'string'})}));
  assert.deepEqual(rules(status),['CG014']);
  assert.match(status.findings[0].location,/^\/responses\/201\//);
});

test('reordering fields or moving an input changes its manifest but preserves finding fingerprints', async t => {
  const {dir,file} = await workspace(t);
  const before = await file('a.json',output(obj({a:{type:'string'},b:{type:'integer'}})));
  const next = await file('b.json',output(obj({a:{type:'boolean'},b:{type:'string'}})));
  const original = await compareFiles(before,next);
  await writeFile(join(dir,'a.json'),JSON.stringify(output(obj({b:{type:'integer'},a:{type:'string'}})),null,2));
  const moved = await file('renamed.json',output(obj({b:{type:'string'},a:{type:'boolean'}})));
  const reordered = await compareFiles(before,moved);
  assert.equal(original.findings.length,2);
  assert.deepEqual(reordered.findings.map(f=>f.fingerprint),original.findings.map(f=>f.fingerprint));
  assert.notEqual(reordered.inputs.old.sha256,original.inputs.old.sha256);
});
