import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { compareFiles } from '../engine/compare.ts';
import type { Finding } from '../engine/report.ts';
import { evaluateImpact } from '../../tests/impact/evaluate.ts';
import { analyzeConsumers } from './index.ts';
import { inspect } from './inspect.ts';
import { hash, registrations, snapshot, type Binding, type Registration } from './registration.ts';
import { renderImpact } from './render.ts';
import { pinImports } from './pins.ts';

const files = ['fixtures/sample/course-v1.openapi.json','fixtures/sample/course-v2.openapi.json'] as const;
const registry = 'apps/sample-api/consumers.json';
const report = await compareFiles(...files);
const [change] = report.findings;
const binding: Binding = {operation:change.operation,origin:'https://api.example',
  client:{module:'sdk',export:'courses',method:'get'},model:{module:'sdk',export:'Course'}};
const load = "import { courses } from 'sdk'; const row = await courses.get(1);";
const sdks: Registration['sdks'] = {
  gh:{protocol:'octokit',sources:[
    {module:'@actions/github',export:'getOctokit',kind:'factory'},
    {module:'@octokit/rest',export:'Octokit',kind:'constructor'}
  ]},
  school:{sources:[{module:'school',export:'Client',kind:'constructor'}]}
};
const mapped: Binding = {operation:change.operation,sdk:{name:'gh',method:'rest.courses.get'}};
const removed = {...change,location:'/path',ruleId:'CG001',fingerprint:'removed'};
const factory = "import * as api from '@actions/github'; const client = api.getOctokit('secret');\n";
const ctor = "import { Octokit as Kit } from '@octokit/rest';\n";
function scan(text: string, bindings = [mapped], others: Record<string,string> = {}) {
  const sources = new Map(Object.entries({'app.ts':text,...others}));
  const files = Object.fromEntries([...sources].map(([file,src])=>[file,hash(src)]));
  return inspect({registration:{repository:'tests/sdk',files,bindings,sdks},revision:'test',sources},[removed,change]);
}

test('factory, named constructor and typed class fields resolve with exact response paths and source coordinates', () => {
  const result = scan(factory+ctor+`
    const {data: row} = await client.rest.courses.get();
    row?.credits;
    class View {
      private readonly service: InstanceType<typeof Kit>;
      constructor() { this.service = new Kit(); }
      async show() {
        const r = await this.service.rest.courses.get();
        return r.data['credits'];
      }
    }
    const {data:{credits: total}} = await new Kit('secret').rest.courses.get();
    client.rest.courses.get().data.credits;
    (await client.rest.courses.get()).credits;
  `);
  assert.deepEqual(result.matches.filter(m=>m.category==='field-read').map(m=>[m.line,m.source.line,m.symbol]),
    [[5,4,'credits'],[11,10,'credits'],[14,14,'total']]);
  assert.equal(result.matches.filter(m=>m.category==='operation-call').length,5);
  assert.ok(result.matches.every(m=>m.via==='sdk-instance' && m.property.length <= 1));
  assert.doesNotMatch(JSON.stringify(result.matches),/secret/);
});

test('registered generic SDKs preserve real data properties and never silently unwrap them', () => {
  const text = "import {Client} from 'school'; const service=new Client(); const r=await service.v1.get(); r.data.credits; r.credits;";
  const result = scan(text,[{operation:change.operation,sdk:{name:'school',method:'v1.get'}}]);
  assert.deepEqual(result.matches.map(m=>m.column),[text.indexOf('service.v1')+1,text.lastIndexOf('credits')+1]);
});

test('pagination follows method references and prepared options without inventing field reads', () => {
  const result = scan(factory+`
    const route = client.rest.courses.get;
    const options = route.endpoint.merge({limit:10});
    const page = await client.paginate(route);
    page.data.credits;
    client.paginate.iterator(options);
    client.paginate(route.endpoint.merge({}));
    client.paginate('GET /courses/{courseId}');
    client.paginate(foreign.rest.courses.get);
    const r = await client.request('GET /courses/{courseId}');
    r.data.credits;
    client.request(dynamic);
  `);
  assert.deepEqual(result.matches.map(m=>[m.line,m.via]),[
    [5,'pagination'],[7,'pagination'],[8,'pagination'],[9,'pagination'],[11,'sdk-instance'],[12,'sdk-instance']]);
  assert.ok(result.unresolved.some(g=>g.reason==='dynamic-method'));
});

test('Promise.all preserves positions and nested bindings, including aliases and omitted elements', () => {
  const result = scan(factory+`
    const batch = Promise.all([unrelated(),client.rest.courses.get(),client.rest.courses.get()]);
    const [first, {data: row}, {data:{credits: units}}] = await batch;
    first.data.credits;
    row.credits;
    const [,second] = await Promise.all([unrelated(),client.rest.courses.get()]);
    second.data.credits;
  `);
  assert.deepEqual(result.matches.filter(m=>m.category==='field-read').map(m=>[m.line,m.source.line]),[[4,3],[6,3],[8,7]]);
  for (const invalid of [
    'const [r] = Promise.all([client.rest.courses.get()]); r.data.credits;',
    'const [r] = await Promise.all([...other,client.rest.courses.get()]); r.data.credits;',
    'const xs = await Promise.all([client.rest.courses.get()]); const alias=xs; alias[0]=other; const [r]=xs; r.data.credits;',
    'async function f(Promise: any){const [r] = await Promise.all([client.rest.courses.get()]); r.data.credits;}',
    'const [r = fallback] = await Promise.all([client.rest.courses.get()]); r.data.credits;'
  ]) assert.ok(scan(factory+invalid).matches.every(m=>m.category==='operation-call'));
});

test('local and re-exported wrappers follow only immutable return values and preserve awaits', () => {
  const result = scan(`import {load as read} from './index.js';
    const unwrap = (r) => r.data;
    const body = unwrap(await read());
    body.credits;
    unwrap(read()).credits;
    const derived = (r) => ({credits: 0});
    derived(await read()).credits;
  `,[mapped],{
    'index.ts':"export {load} from './api.js';",
    'api.ts':factory+'export async function load(){ const r = await client.rest.courses.get(); return r; }'
  });
  assert.deepEqual(result.matches.map(m=>[m.file,m.line,m.source.file]),[['app.ts',4,'api.ts'],['api.ts',2,'api.ts']]);
});

test('a private arrow wrapper can forward a verified factory result or unwrap its data', () => {
  const result = scan(factory+`
    const fetchCourse = async (sdk) => {
      const {data} = await sdk.rest.courses.get();
      return data;
    };
    const row = await fetchCourse(client);
    row.credits;
    (await passthrough(row)).credits;
    function passthrough(value) { return value; }
  `);
  assert.deepEqual(result.matches.map(m=>[m.line,m.source.line]),[[4,4],[8,4],[9,4]]);
});

test('early exits preserve the only response through an imported wrapper, never an alternative payload', () => {
  const cases = [
    ['if (!ok) return;',true],
    ['if (!ok) { log(); return undefined; }',true],
    ['if (!ok) return null;',true],
    ['if (!ok) throw Error();',true],
    ['if (!ok) return {data:other};',false],
    ['if (!ok) { if (fallback) return other; return; }',false],
    ['if (!ok) log();',false],
    ['if (!ok) return; else return other;',false],
    ['const undefined = other; if (!ok) return undefined;',false]
  ] as const;
  for (const [guard,expected] of cases) {
    const result = scan("import {load} from './service'; const row = await load(ok); row?.data.credits;",
      [mapped],{'service.ts':factory+'export async function load(ok) { '+guard+' return client.rest.courses.get(); }'});
    const reads = result.matches.filter(m=>m.category==='field-read');
    assert.equal(reads.length,Number(expected),guard);
    if (expected) assert.equal(reads[0].source.file,'service.ts');
  }
});

test('legacy Octokit methods require the same receiver and resource, with ambiguity rejected', () => {
  const r = scan(factory+`
    const r = await client.courses.get();
    r.data.credits;
    client.paginate(client.courses.get);
    client.people.get();
    unknown.courses.get();
    client.get();
  `);
  assert.deepEqual(r.matches.map(m=>[m.line,m.via]),[[3,'sdk-instance'],[4,'sdk-instance'],[5,'pagination']]);
  const alternate = {operation:'GET /other',sdk:{name:'gh',method:'courses.get'}};
  const conflict = scan(factory+'client.courses.get();',[mapped,alternate]);
  assert.equal(conflict.matches.length,0);
  assert.ok(conflict.unresolved.some(g=>g.reason==='ambiguous-binding'));
  const generic = scan("import {Client} from 'school'; new Client().courses.get();",
    [{operation:change.operation,sdk:{name:'school',method:'rest.courses.get'}}]);
  assert.equal(generic.matches.length,0);
});

test('a registered holder type links only its declared SDK member', () => {
  const text = `import type {Tools} from 'toolkit';
    function run(t: Tools) {
      t.api.rest.courses.get();
      t.rest.courses.get();
      t.other.rest.courses.get();
    }
    function f(t: any) { t.api.rest.courses.get(); }
    function g(t: {api: unknown}) { t.api.rest.courses.get(); }`;
  const registration: Registration = {repository:'tests/holder',files:{'app.ts':hash(text)},bindings:[mapped],
    sdks:{gh:{protocol:'octokit',sources:[{module:'toolkit',export:'Tools',kind:'type',member:'api'}]}}};
  const result = inspect({registration,revision:'test',sources:new Map([['app.ts',text]])},[removed]);
  assert.deepEqual(result.matches.map(m=>m.line),[3]);
  const edited = text.replace('t.api.rest.courses.get();','t.api = other; t.api.rest.courses.get();');
  const unsafe = inspect({registration,revision:'test',sources:new Map([['app.ts',edited]])},[removed]);
  assert.deepEqual(unsafe.matches,[]);
  assert.ok(unsafe.unresolved.some(g=>g.reason==='mutable'));
});

test('registered request wrappers require exact local symbols, paths and HTTP methods', () => {
  const result = scan(`async function request(path,init) { return customTransport(path,init); }
    const r = await request('/courses/42');
    r.credits;
    request('/courses/42',{method:'POST'});
    request('//third.party/courses/42');
    request(path);
    function other(request) { request('/courses/42'); }
  `,[{operation:change.operation,request:{file:'app.ts',function:'request'}}]);
  assert.deepEqual(result.matches.map(m=>[m.line,m.via]),[[2,'request-wrapper'],[3,'request-wrapper']]);
  assert.ok(result.unresolved.some(g=>g.reason==='dynamic-url'));
});

test('shadowing, mixed call sites, writes, any and ambiguous client maps fail closed', () => {
  for (const text of [
    'const client={}; client.rest.courses.get();',
    "import {Octokit} from 'foreign'; new Octokit().rest.courses.get();",
    factory+'function f(client: any) { client.rest.courses.get(); }',
    factory+'function f(c) { c.rest.courses.get(); } f(client); f(foreign);',
    factory+'let copy=client; copy=other; copy.rest.courses.get();',
    factory+'const copy=client.rest; copy.courses = foreign; client.rest.courses.get();',
    factory+"client['rest.courses.get']();",
    ctor+'class C { c: Kit; reset() {this.c=other} run() {this.c.rest.courses.get()} }',
    ctor+'type InstanceType<T> = any; function f(x:InstanceType<typeof Kit>){x.rest.courses.get()}',
    factory+'client.rest[dynamic].get();'
  ]) assert.deepEqual(scan(text).matches,[],text);
  const r = scan(factory+'client.rest.courses.get();',[mapped,{...mapped,operation:'GET /other'}]);
  assert.equal(r.matches.length,0);
  assert.ok(r.unresolved.some(g=>g.reason==='ambiguous-binding'));
  const edit = scan(factory+'const r=await client.rest.courses.get(); r.data = other; r.data.credits;');
  assert.ok(edit.matches.every(m=>m.category==='operation-call'));
  assert.ok(edit.unresolved.some(g=>g.reason==='mutable'));
});
test('Octokit detects exact package exports, namespace aliases and Probot holders with no explicit sources', async t => {
  const dir = await temporary(t), file = join(dir,'registration.json');
  const text = `import {Octokit as Actions} from '@octokit/action';
    import type {Context as Hook} from 'probot';
    import * as core from '@octokit/core';
    new Actions().rest.courses.get();
    function run(ctx: Hook) { ctx.octokit.courses.get(); ctx.other.courses.get(); }
    new core.Octokit().courses.get();
    function shadow(Actions: any) { new Actions().courses.get(); }
    import {Octokit} from 'not-octokit';
    new Octokit().courses.get();`;
  await writeFile(join(dir,'app.ts'),text);
  const save = async (gh:unknown, aliases:unknown=[])=>writeFile(file,JSON.stringify({version:1,consumers:[
    {repository:'sdk',files:{'app.ts':hash(text)},sdks:{gh},bindings:[{...mapped,sdk:{...mapped.sdk,aliases}}]}
  ]}));
  await save({protocol:'octokit'});
  const result = await analyzeConsumers(file,[removed]);
  assert.deepEqual(result.consumers[0].matches.map(m=>m.line),[4,5,6]);
  assert.deepEqual(result.consumers[0].unresolved.filter(g=>g.reason==='missing-import').map(g=>g.at?.line),[8]);
  await save({...sdks.gh,autoDetect:false});
  assert.deepEqual((await analyzeConsumers(file,[removed])).consumers[0].matches,[]);
  for (const invalid of [{},{protocol:'octokit',autoDetect:false},{...sdks.gh,autoDetect:'yes'}]) {
    await save(invalid);
    assert.throws(()=>registrations(file),/Invalid consumer/);
  }
  for (const aliases of ['legacy',['rest..get'],['x','x'],['rest.courses.get'],Array(17).fill('x')]) {
    await save({protocol:'octokit'},aliases);
    assert.throws(()=>registrations(file),/Invalid consumer/);
  }
});

test('method aliases stay scoped to their receiver, resource and operation, including pagination', () => {
  const compare = {...mapped,sdk:{name:'gh',method:'rest.repos.compareCommitsWithBasehead'}};
  const result = scan(factory+`
    client.repos.compareCommits();
    const {compareCommits: compare} = client.rest.repos;
    client.paginate(compare);
    client.rest.other.compareCommits();
    client.rest.repos.compareCommitsWithBasehead();
    other.repos.compareCommits();`,[compare]);
  assert.deepEqual(result.matches.map(m=>[m.line,m.via]),[[3,'sdk-instance'],[5,'pagination'],[7,'sdk-instance']]);
  const code = "import {Client} from 'school'; const api=new Client(); api.legacy.read(); api.v2.read(); api.read();";
  const custom = {...mapped,sdk:{name:'school',method:'v2.read',aliases:['legacy.read']}};
  assert.equal(scan(code,[custom]).matches.length,2);
  const r = scan(code,[custom,{operation:'GET /foreign',sdk:{name:'school',method:'legacy.read'}}]);
  assert.equal(r.matches.length,1);
  assert.ok(r.unresolved.some(g=>g.reason==='ambiguous-binding'));
});

test('destructuring preserves typed and privately supplied client identities through renamed and nested keys', () => {
  const r = scan(ctor+`
    interface Options { service: { sdk:InstanceType<typeof Kit> } }
    type Config = Options;
    function view({service:{sdk:api}}:Config) { api.courses.get(); }
    function list({kit:c}:{kit:Kit}) { c.paginate(c.courses.get); }
    const actual = new Kit();
    const use = ({actual:client})=>client.courses.get();
    use({actual});
    function mixed({v}) { v.courses.get(); }
    mixed({v:actual}); mixed({v:foreign});
    function reset({kit:k}:{kit:Kit}) { k=foreign; k.courses.get(); }
    function defaults({k=actual}:{k:Kit}) { k.courses.get(); }
    function loose({k}:{k:any}) { k.courses.get(); }
    function unknown({rest}:{rest:unknown}) { rest.courses.get(); }
    export const exposed = ({actual:x})=>x.courses.get();
    exposed({actual});`);
  assert.deepEqual(r.matches.map(m=>m.line),[5,6,8]);
  assert.ok(r.unresolved.some(g=>g.reason==='mutable'));
});

test('private destructured parameters trace a response at the read and through returned arguments', () => {
  const r = scan(factory+`
    function show({data:{credits:units}}) { return units; }
    const unwrap = ({reply:{data:value}}) => value;
    const reply = await client.courses.get();
    show(reply);
    unwrap({reply}).credits;
    function mixed({data:{credits}}) { return credits; }
    mixed(reply); mixed(other);
    const reset = ({data}) => { data = foreign; return data; };
    reset(reply).credits;`);
  assert.deepEqual(r.matches.filter(m=>m.category==='field-read').map(m=>[m.line,m.source.line]),[[3,5],[7,5]]);
});

test('if/else, return arms and ternaries keep only possible producers, without asserting a guard conflict', () => {
  const other = {operation:'GET /other',sdk:{name:'gh',method:'rest.other.get'}};
  for (const body of [
    'if (take) return client.courses.get(); return client.other.get();',
    'if (take) { return client.courses.get(); } else { return client.other.get(); }',
    'let r; if (take) r=await client.courses.get(); else r=await client.other.get(); return r;',
    'return take ? client.courses.get() : client.other.get();'
  ]) {
    const r = scan(factory+`
      async function get(take) { ${body} }
      (await get(true)).data.credits;
      (await get(false)).data.credits;
      const units = (await get(flag)).data.credits;
      if (typeof units !== 'number') throw Error();`,[mapped,other]);
    const reads = r.matches.filter(m=>m.category!=='operation-call');
    assert.deepEqual(reads.map(m=>[m.line,m.conditional,m.category]),[[4,undefined,'field-read'],[6,true,'field-read']],body);
    assert.match(renderImpact({version:1,status:'analyzed',consumers:[r]},[removed,change],false),/can come from/);
  }
});

test('local joins deduplicate one field read, preserve both source positions and reject extra assignments', () => {
  const code = factory+`
    let value;
    if (flag) value = await client.courses.get();
    else value = await client.courses.get();
    value.data.credits;`;
  const fields = (text:string)=>scan(text).matches.filter(m=>m.category==='field-read');
  const reads = fields(code);
  assert.equal(reads.length,1);
  assert.equal(reads[0].conditional,true);
  assert.equal(reads[0].source.line,4);
  assert.equal(reads[0].alternativeSources?.[0].line,5);
  for (const invalid of [
    code+'value=other;',
    code.replace('else value = await client.courses.get();','else value = foreign();'),
    code.replace('else value = await client.courses.get();',''),
    code.replace('else value = await client.courses.get();','else value = {data:other};'),
    code+'value.data.credits = 9;'
  ]) assert.deepEqual(fields(invalid),[]);
});

test('native fetch wrappers trace raw and decoded responses with exact verb and origin checks', () => {
  const r = check(`
    const raw = (verb,url) => fetch(url,{method:verb});
    async function load(url) { const res = await fetch(url); return res.json(); }
    const response = await raw('GET','https://api.example/courses/42?key=private');
    (await response.json()).credits;
    response.credits;
    const decoded = await load('https://api.example/courses/42');
    decoded.credits;
    load('https://elsewhere.example/courses/42');
    raw('POST','https://api.example/courses/42');
    raw(verb,'https://api.example/courses/42');
    raw('GET',url);
    raw('GET','https://api.example/courses/../42');
    load('https://api.example/courses/42/extra');
    function fake(verb,url) { return transport(url,{method:verb}); }
    fake('GET','https://api.example/courses/42');`,[removed,change]);
  assert.deepEqual(r.matches.map(m=>[m.line,m.source.line,m.via]),
    [[4,4,'request-wrapper'],[5,4,'request-wrapper'],[7,7,'request-wrapper'],[8,7,'request-wrapper']]);
  assert.doesNotMatch(JSON.stringify(r.matches),/private/);
  for (const reason of ['dynamic-method','dynamic-url']) assert.ok(r.unresolved.some(g=>g.reason===reason));
});

test('optional fetch options default to GET, while unknown overrides and any do not resolve', () => {
  const r = check(`const get = (path, init?)=>fetch('https://api.example'+path,init);
    get('/courses/42');
    get('/courses/42',{method:'POST'});
    get('/courses/42',options);
    const request = (id)=>fetch(\`https://api.example/courses/\${id}\`);
    request(42);
    request(unknown as any);
    const method = 'GET';
    const run = (method,url)=>fetch(url,{method});
    run(method,'https://api.example/courses/42');`,[removed]);
  assert.deepEqual(r.matches.map(m=>m.line),[2,6,10]);
});

test('class HTTP helpers use the actual transport and treat configurable origins and paths as conditional', () => {
  const helper = `class Client {
    private readonly base:string;
    private readonly send:typeof fetch;
    constructor(options) {
      this.base=options.url ?? 'https://api.example';
      this.send=options.transport ?? fetch;
    }
    private async call(method,url) {
      let response;
      try { response = await this.send(url,{method}); } catch(e) { throw e; }
      if (!response.ok) throw Error();
      return response;
    }
    async read(id) {
      const r=await this.call('GET',\`\${this.base}/courses/\${id}\`);
      const row=await r.json();
      return row.credits;
    }
  }`;
  const r = check(helper,[removed,change]);
  assert.deepEqual(r.matches.map(m=>[m.line,m.conditional]),[[15,true],[17,true]]);
  for (const invalid of [
    helper.replace('options.transport ?? fetch','options.transport'),
    helper.replace('this.send(url,{method})','this.send(url,{method,...settings})'),
    helper.replace("options.url ?? 'https://api.example'",'options.url'),
    helper.replace('https://api.example','https://other.example'),
    helper.replace('return response;', 'return arbitrary();'),
    helper.replace('throw Error();','return other;'),
    helper.replace('await this.send','await fake'),
    helper.replace('private readonly base','private base'),
    helper.replace('async read(id) {','async read(id) { this.call=foreign;')
  ]) assert.deepEqual(check(invalid,[removed,change]).matches,[],invalid);
});

test('HTTP path templates never choose arbitrarily between a single and compound path parameter', () => {
  const src = "const read = (url)=>fetch(url); read(`https://api.example/courses/${value}/sections/${id}`);";
  const two = {...binding,operation:'GET /courses/{school}/{class}/sections/{id}'};
  const one = {...binding,operation:'GET /courses/{class}/sections/{id}'};
  const finding = {...removed,operation:two.operation};
  const ambiguous = check(src,[finding],[two,one]);
  assert.deepEqual(ambiguous.matches,[]);
  assert.ok(ambiguous.unresolved.some(g=>g.reason==='ambiguous-binding'));
  assert.equal(check(src,[finding],[two]).matches[0]?.conditional,true);
  assert.deepEqual(check('function f(fetch){'+src+'}',[finding],[two]).matches,[]);
});

test('traces a decoded response through an imported typed consumer and a second helper', () => {
  const r = scan(`import { display as show } from './view';
    fetch('https://api.example/courses/1?key=private').then(r=>r.json()).then(row=>show(row));`,
    [binding],{'view.ts':`export function display(row:{credits:number}) { return render(row); }
    function render(course:{credits:number}) { return course.credits; }`});
  const fields = r.matches.filter(m=>m.property.length);
  assert.equal(fields.length,1);
  const [m] = fields;
  assert.equal(m.function,'render');
  assert.equal(m.conditional,true);
  assert.deepEqual(m.trace?.map(s=>s.action),['then','decode','return','then','argument','parameter','argument','parameter','read']);
  assert.equal(m.trace?.at(-1)?.file,'view.ts');
  assert.doesNotMatch(JSON.stringify(m),/private/);
});

test('links an exact scalar read to a throwing helper without double counting it', () => {
  const text = factory+`
    function projected(units:number) {
      if (typeof units !== 'number') throw Error();
      return units + 3;
    }
    async function view() {
      const row = (await client.rest.courses.get()).data;
      const value = row.credits;
      return projected(value);
    }`;
  const fields = scan(text).matches.filter(m=>m.property.length);
  assert.equal(fields.length,1);
  const [m] = fields;
  assert.equal(m.function,'view');
  assert.equal(m.category,'guard-conflict');
  assert.equal(m.conflict?.at.function,'projected');
  assert.equal(m.conflict?.arithmetic?.line,5);
  assert.deepEqual(m.trace?.map(s=>s.action),['unwrap','alias','read','alias','argument','parameter']);
  for (const src of [text+'projected(other);',text.replace('projected(value)','projected(Number(value))'),
    text.replace('throw Error()','return 0'),text.replace('units:number','units:any')]) {
    assert.ok(scan(src).matches.every(m=>!m.conflict));
  }
});

test('rejects foreign calls, writes, defaults, spread and unrelated thenables', () => {
  for (const code of [
    'function f(row){return row.credits} f(reply); f(other);',
    'function f(row){row=other; return row.credits} f(reply);',
    'function f(row=other){return row.credits} f(reply);',
    'function f(row){return row.credits} f(...arr);',
    'function f(row){return row.credits} f(reply); other(f);',
    'reply.then(row=>row.credits);',
    'client.rest.courses.get().then(row=>row.credits);',
    'client.rest.courses.get().then(r=>r.data,err=>other).then(row=>row.credits);',
    'function f(row){return row.credits} f(reply); reply.credits=0;'
  ]) assert.equal(scan(factory+'const {data:reply}=await client.rest.courses.get();'+code)
    .matches.filter(m=>m.property.length).length,0,code);
});

test('inferred Probot events and utility projections keep SDK identity only for retained members', () => {
  const src = `import type {Context, ApplicationFunction, ProbotOctokit} from 'probot';
    type View = Pick<Omit<Context,'payload'> & {payload:object}, 'octokit'>;
    function use(c:View){c.octokit.courses.get(); c.github.courses.get()}
    function old(c:Context){c.github.courses.get()}
    function instance(c:ProbotOctokit){c.courses.get()}
    const app: ApplicationFunction = robot=>robot.on('event', ctx=>ctx.octokit.courses.get());
    function other(robot){robot.on('event', ctx=>ctx.octokit.courses.get())}
    function omitted(x:Omit<Context,'octokit'>){x.octokit.courses.get()}
    function replaced(x:Context & {octokit:unknown}){x.octokit.courses.get()}`;
  assert.deepEqual(scan(src).matches.map(m=>m.line),[3,4,5,6]);
  assert.equal(scan(src+'\ntype Pick<T,K> = T;').matches.length,3);
});

test('a single dominating SDK assignment supports private calls with erased types as conditional evidence only', () => {
  const src = factory+`function go(){
    let inst; try { inst=client; run(inst); } catch {}
    function run(x:any){x.rest.courses.get()}
  }`;
  const result = scan(src);
  assert.equal(result.matches[0]?.conditional,true);
  assert.ok(result.unresolved.some(g=>g.reason==='any'));
  for (const code of ['run(inst); inst=other;', 'run(inst); run(other);', 'run(inst); inst=client;','run(other);'])
    assert.equal(scan(src.replace('run(inst);',code)).matches.length,0);
});

test('factory envelopes require the actual JSON decoder, receiver type and returned transport', () => {
  const src = `function make({send=globalThis.fetch,base='https://api.example'}) {
    async function request(path:string) {
      const res = await send(base + path);
      const text = await res.text();
      return {status:res.status,data:text?JSON.parse(text):null};
    }
    return {request};
  }
  type API=ReturnType<typeof make>;
  async function view(api:Pick<API,'request'>) {
    const {data} = await api.request('/courses/1');
    return data.credits;
  }`;
  const r = check(src,[removed,change]);
  assert.deepEqual(r.matches.map(m=>m.category),['operation-call','field-read']);
  assert.ok(r.matches.every(m=>m.conditional));
  assert.deepEqual(r.matches[1].trace?.map(s=>s.action),['decode','unwrap','read']);
  for (const code of [src+'\nconst JSON=foreign;',src.replace('parse(text)','parse(other)'),
    src.replace('globalThis.fetch','other'),src.replace('Pick','Omit'),src.replace('return {request}','return {request:foreign}'),
    src.replace('const {data}', 'const copy=api; copy.request=other; const {data}'),
    src.replace('text?JSON.parse(text):null','res.json()'),
    src.replace('await res.text()', 'await other.text()')]) assert.equal(check(code).matches.length,0);
  assert.equal(check(src.replace('text?JSON.parse(text):null','await res.json()')).matches.length,1);
});

test('a validated compound path is distinguishable from a single route parameter', () => {
  const src = "function make({slug}){if(!/^[a-z]+\\/[a-z]+$/.test(slug)) throw Error();"+
    "const read=(url)=>fetch(url); read(`https://api.example/courses/${slug}`);}";
  const pair = {...binding,operation:'GET /courses/{school}/{class}'};
  const run = (s:string)=>check(s,[{...removed,operation:pair.operation}],[binding,pair]);
  assert.equal(run(src).matches[0]?.conditional,true);
  assert.equal(run(src.replace('slug))','other))')).matches.length,0);
  assert.equal(run(src.replace('throw Error()','log()')).matches.length,0);
});

function check(text: string, findings = [change], bindings = [binding]) {
  const registration = {repository:'tests/sample',files:{'app.ts':hash(text)},bindings};
  return inspect({registration,revision:'test',sources:new Map([['app.ts',text]])},findings);
}

test('sample traces the same binding from fetch to rejection and arithmetic with exact locations', async () => {
  const result = await analyzeConsumers(registry,report.findings);
  assert.equal(result.status,'analyzed');
  const [c] = result.consumers;
  assert.match(c.revision!,/^sha256:[a-f0-9]{64}$/);
  assert.equal(c.files,1);
  assert.equal(c.matches.length,1);
  const [m] = c.matches;
  assert.equal(m.fingerprint,change.fingerprint);
  assert.equal(m.category,'guard-conflict');
  assert.equal(m.function,'projectedCredits');
  assert.equal(m.symbol,'credits');
  assert.equal(m.conflict?.rejects,'string');
  const text = await readFile('apps/sample-api/consumer.ts','utf8');
  for (const [site,token] of [[m,'credits'],[m.source,'fetch('],[m.conflict!.at,'typeof credits'],
      [m.conflict!.arithmetic!,'credits + 3']] as const) {
    assert.equal(site.file,'consumer.ts');
    assert.ok(text.split(/\r?\n/)[site.line-1].slice(site.column-1).startsWith(token));
  }
  assert.deepEqual(await analyzeConsumers(registry,report.findings),result);
});

test('the two-file trace predicts the actual v1 and v2 example outcomes offline', async t => {
  const impact = await analyzeConsumers('fixtures/impact/flow/consumers.json',report.findings);
  assert.equal(impact.status,'analyzed');
  const [consumer] = impact.consumers;
  assert.equal(consumer.matches.length,1);
  const [m] = consumer.matches;
  assert.equal(m.source.file,'catalog.ts');
  assert.equal(m.category,'guard-conflict');
  assert.equal(m.conflict?.at.function,'projectedCredits');
  assert.equal(m.function,'renderCourse');
  const rendered = renderImpact(impact,report.findings,false);
  assert.match(rendered,/projectedCredits\(\) rejects string values/);
  assert.match(rendered,/Guard view\.ts:4:7/);
  const {renderCourse} = await import('../../fixtures/impact/flow/view.ts');
  const examples = await Promise.all(files.map(async file=>{
    const contract = JSON.parse(await readFile(file,'utf8'));
    return contract.paths['/courses/{courseId}'].get.responses['200'].content['application/json'].example;
  }));
  const transport = t.mock.method(globalThis,'fetch',async (url:unknown)=>{
    assert.equal(url,'https://catalog.example/courses/101');
    return Response.json(examples.shift());
  });
  assert.equal(await renderCourse(),6);
  await assert.rejects(renderCourse(),/Expected numeric credits/);
  assert.equal(transport.mock.callCount(),2);
});

test('the pinned course SDK example finds both reads through the shared wrapper', async () => {
  const result = await analyzeConsumers('fixtures/impact/sdk/consumers.json',report.findings);
  assert.equal(result.status,'analyzed');
  assert.deepEqual(result.consumers[0].matches.map(m=>[m.line,m.column,m.source.line,m.category,m.via]),[
    [12,11,6,'guard-conflict','sdk-instance'],[16,27,6,'field-read','sdk-instance']]);
});

test('labeled corpus measures exact matches, controls and unresolved coverage', async () => {
  const score = await evaluateImpact();
  assert.equal(score.tp,8);
  assert.equal(score.negatives,6);
  assert.deepEqual(score.falseMatches,[]);
  assert.deepEqual(score.missed,[]);
  assert.deepEqual(score.unexpected,[]);
  assert.equal(score.precision,1);
  assert.equal(score.recall,1);
  assert.deepEqual(score.unresolved.sort(),['any','dynamic-key','dynamic-url','missing-import',
    'mutable','unresolved-symbol','unsupported-flow']);
});

test('simple wrappers, literal bracket keys, nested aliases and escaped property names trace to the right finding', () => {
  const nested = {...change,location:change.location.replace('credits','details/properties/a~1b~0c'),fingerprint:'nested'};
  const result = check(load+"const copy=row.details; const { 'a/b~c': total }=copy; row.credits; row['unrelated'];",
    [change,nested]);
  assert.deepEqual(result.matches.map(m => [m.fingerprint,m.property,m.symbol]),[
    ['nested',['details','a/b~c'],'total'],[change.fingerprint,['credits'],'credits']]);
  assert.deepEqual(result.unresolved,[]);
});

test('removed operations and changed requests identify calls only, including calls through an imported SDK', () => {
  const removed = {...change,ruleId:'CG001',location:'/path'};
  const request = {...change,ruleId:'CG008',location:'/parameters/query/limit/schema',fingerprint:'request'};
  const result = check(load+"row.credits; fetch('https://api.example/courses/22');",[removed,request]);
  assert.deepEqual(result.matches.map(m => m.via),['generated-client','generated-client','fetch','fetch']);
  assert.ok(result.matches.every(m => m.category === 'operation-call' && !m.property.length && !m.conflict));
});

test('unmapped responses, missing awaits and unsupported paths never promote an operation to a field read', () => {
  const result = check("import {courses} from 'sdk'; courses.get(1).credits;",[
    change,{...change,location:change.location.replace('/200/','/404/'),fingerprint:'err'},
    {...change,location:change.location.replace('/properties/','/items/properties/'),fingerprint:'array'}]);
  assert.deepEqual(result.matches,[]);
  assert.deepEqual(result.unresolved.map(g => g.reason),['unmapped-operation','unsupported-location','unsupported-flow']);
});

test('a conditional fallback, inverted test or another variable cannot establish a conflicting guard', () => {
  for (const guard of [
    "if (typeof n !== 'number') return 0;",
    "if (typeof other !== 'number') throw Error();",
    "if (typeof n === 'number') throw Error();",
    "if (typeof n !== 'number' && n == null) throw Error();",
    "if (typeof n !== 'number') { if (enabled) throw Error(); }"
  ]) {
    const result = check(load+'function f(other: unknown) { const { credits:n } = row; '+guard+' return n + 3; }');
    assert.deepEqual(result.matches.map(m=>m.category),['field-read']);
  }
});

test('shadowed fetch, unregistered SDK calls, duplicate mappings and dynamic options cannot produce confident evidence', () => {
  const text = "function f(fetch: any) { return fetch('https://api.example/courses/1'); }"+
    "fetch('https://api.example/courses/2',{...options}); await fetch(url);"+
    "import {courses} from 'sdk'; (await courses.other()).credits;";
  const r = check(text,[{...change,location:'/method',ruleId:'CG002'}]);
  assert.equal(r.matches.length,0);
  assert.deepEqual(r.unresolved.map(g=>g.reason),['dynamic-method','dynamic-url']);
  const ambiguous = check(load+'row.credits;',[change],[binding,{...binding,operation:'GET /unrelated'}]);
  assert.equal(ambiguous.matches.length,0);
  assert.ok(ambiguous.unresolved.some(g=>g.reason==='ambiguous-binding'));
});

test('untrusted sources stay inert, malformed files and cycles give bounded diagnostics', () => {
  assert.equal(check("throw Error('execution');"+load+'row.credits;').matches.length,1);
  assert.equal(check(load+'const bad = ; row.credits;').unresolved[0].reason,'syntax');
  const loop = check('const a = b; const b = a; a.credits;');
  assert.ok(loop.unresolved.some(g=>g.reason==='trace-limit'));
  const result = check(load+'row.credits=7;');
  assert.equal(result.matches.length,0);
  assert.equal(result.unresolved[0].reason,'mutable');
});

test('generated parameter destructuring resolves, but reassignment and writes through aliases invalidate evidence', () => {
  const type = "import type {Course as C} from 'sdk';";
  const match = check(type+'function show({credits:n}: C) { return n; }');
  assert.deepEqual(match.matches.map(m => [m.symbol,m.category,m.via]),[['n','field-read','generated-model']]);
  const missing = check('function f(row: Undeclared) { return row.credits; }');
  assert.equal(missing.unresolved[0].reason,'unresolved-symbol');
  for (const code of [
    type+'function f(x:C) { x = {credits:3}; return x.credits; }',
    load+'const alias = row; alias.credits = 3; const n = row.credits;'
  ]) {
    const result = check(code);
    assert.equal(result.matches.length,0);
    assert.ok(result.unresolved.some(g=>g.reason==='mutable'));
  }
});

async function temporary(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(),'cg-impact-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('an omitted module requires an exact scoped export mapping and supplied source takes priority', async t => {
  const dir = await temporary(t);
  const path = join(dir,'consumer.json');
  const text = "import {Kit as Client} from './adapter'; new Client().rest.courses.get();";
  const source = {module:'./adapter',export:'Kit',kind:'constructor',from:'a.ts'};
  const files: Record<string,string> = {'a.ts':hash(text),'b.ts':hash(text)};
  const save = async (entry: unknown) => writeFile(path,JSON.stringify({version:1,consumers:[
    {repository:'example',files,sdks:{gh:{protocol:'octokit',sources:[entry]}},bindings:[mapped]}
  ]}));
  for (const file of Object.keys(files)) await writeFile(join(dir,file),text);
  await save(source);
  const result = await analyzeConsumers(path,[removed]);
  assert.equal(result.status,'partial');
  assert.deepEqual(result.consumers[0].matches.map(m=>m.file),['a.ts']);
  assert.equal(result.consumers[0].unresolved.filter(g=>g.reason==='missing-import').length,2);
  for (const invalid of [{from:undefined},{from:'absent.ts'},{module:'../adapter'},{member:'unsafe'}]) {
    await save({...source,...invalid});
    assert.throws(()=>registrations(path),/Invalid consumer/);
  }
  const other = 'export class Kit {}';
  await writeFile(join(dir,'adapter.ts'),other);
  files['adapter.ts']=hash(other);
  await save(source);
  const resolved = await analyzeConsumers(path,[removed]);
  assert.equal(resolved.status,'analyzed');
  assert.deepEqual(resolved.consumers[0].matches,[]);
});

test('opt-in pinning follows relative imports and re-exports once within the snapshot root', async t => {
  const dir = await temporary(t);
  await mkdir(join(dir,'api'));
  const input = {
    'app.ts':"import {load} from './api'; import 'external'; import '../outside'; import './missing';",
    'api/index.ts':"export {load} from './load.js';",
    'api/load.tsx':"import '../app'; export const load = () => 3;"
  };
  for (const [key,value] of Object.entries(input)) await writeFile(join(dir,key),value);
  await writeFile(join(dir,'ignored.ts'),'throw Error()');
  const expected = Object.fromEntries(Object.entries(input).map(([k,v])=>[k,hash(v)]));
  assert.deepEqual(pinImports(dir,['app.ts']),expected);
  for (const f of ['../outside.ts','node_modules/x.ts','dir/file.d.ts','absent.ts']) {
    assert.throws(()=>pinImports(dir,[f]));
  }
  const proc = spawnSync(process.execPath,[join(process.cwd(),'packages/dependency-analysis/hash.ts'),
    '--include-imports','app.ts'],{cwd:dir,windowsHide:true,encoding:'utf8'});
  assert.equal(proc.status,0,proc.stderr);
  assert.deepEqual(JSON.parse(proc.stdout),expected);
  await writeFile(join(dir,'api/load.tsx'),'x'.repeat(262145));
  assert.throws(()=>pinImports(dir,['app.ts']),/budget/);
});

test('SDK and request bindings validate pins, exports, protocols and method paths in the real worker', async t => {
  const dir = await temporary(t);
  const file = join(dir,'manifest.json');
  const source = factory+"const {data} = await client.rest.courses.get(); data.credits;";
  await writeFile(join(dir,'app.ts'),source);
  const valid = {repository:'sample/sdk',files:{'app.ts':hash(source)},sdks,bindings:[mapped]};
  const save = (consumer: unknown) => writeFile(file,JSON.stringify({version:1,consumers:[consumer]}));
  await save(valid);
  const result = await analyzeConsumers(file,[change]);
  assert.equal(result.status,'analyzed');
  assert.equal(result.consumers[0].matches[0].via,'sdk-instance');
  for (const invalid of [
    {bindings:[{...mapped,sdk:{name:'missing',method:'get'}}]},
    {bindings:[{...mapped,sdk:{name:'gh',method:'rest..get'}}]},
    {bindings:[{...mapped,request:{file:'absent.ts',function:'request'}}]},
    {sdks:{gh:{...sdks.gh,protocol:'other'}}},
    {sdks:{gh:{sources:[{module:'sdk',export:'create',kind:'other'}]}}},
    {sdks:{gh:{sources:[]}}}
  ]) {
    await save({...valid,...invalid});
    assert.throws(()=>registrations(file),/Invalid consumer/);
  }
});

test('registered snapshots verify pins, allow CRLF, reject escapes and isolate a stale consumer', async t => {
  const dir = await temporary(t);
  const file = join(dir,'manifest.json');
  const source = load+'\nrow.credits;\n';
  const good = {repository:'demo/a',files:{'app.ts':hash(source)},bindings:[binding]};
  const stale = {...good,repository:'demo/b',files:{'app.ts':hash('other')}};
  await writeFile(join(dir,'app.ts'),source.replaceAll('\n','\r\n'));
  await writeFile(file,JSON.stringify({version:1,consumers:[good,stale]}));
  const result = await analyzeConsumers(file,[change]);
  assert.equal(result.status,'partial');
  assert.equal(result.consumers[0].matches.length,1);
  assert.match(result.consumers[1].error!,/hash mismatch/);
  assert.deepEqual(result.consumers[1].matches,[]);
  for (const path of ['../app.ts','/app.ts','D:/app.ts','..\\app.ts','nested/.env','node_modules/unsafe.ts']) {
    await writeFile(file,JSON.stringify({version:1,consumers:[{...good,files:{[path]:hash(source)}}]}));
    assert.throws(()=>registrations(file),/Invalid consumer/);
  }
  await writeFile(join(dir,'app.ts'),'x'.repeat(262145));
  assert.throws(()=>snapshot(file,good),/budget/);
});

test('missing registrations, worker timeouts and no findings have explicit statuses', async () => {
  assert.equal((await analyzeConsumers('missing.json',[change])).status,'unavailable');
  assert.match((await analyzeConsumers(registry,[change],1)).error!,/time limit/);
  assert.equal((await analyzeConsumers('missing.json',[])).status,'not-applicable');
});

test('hostile snippets remain literal and source arguments stay out of call evidence', () => {
  const payload = check(load+"row['credits'];");
  payload.matches[0].snippet = 'hi`|<b>\n## forged\u001b\u202e';
  const md = renderImpact({version:1,status:'analyzed',consumers:[payload]},[change],true);
  assert.doesNotMatch(md,/\n## forged|\u001b|\u202e|hi`\|/);
  assert.match(md,/\\u0060\|/);
  const call = check("import {courses} from 'sdk'; courses.get('private');",[{...change,location:'/path'}]);
  assert.ok(!JSON.stringify(call.matches).includes('private'));
});

function cli(args: readonly string[], mock = false) {
  const script = "globalThis.fetch=async (_,init)=>{const body=JSON.parse(init.body);"+
    "if(/consumer.ts|projectedCredits|sample-api|credits/.test(init.body))throw Error('consumer evidence sent');"+
    "const {findingId}=JSON.parse(body.input.slice(10,-11));"+
    "const text=JSON.stringify({findingId,possibleImpact:'Clients may reject this response during decoding.',"+
    "consumerAction:'Test the decoder with both representations.'});"+
    "return Response.json({object:'interaction',status:'completed',model:body.model,"+
    "steps:[{type:'model_output',content:[{type:'text',text}]}]});};";
  const preload = mock ? ['--import','data:text/javascript;base64,'+Buffer.from(script).toString('base64')] : [];
  const result = spawnSync(process.execPath,[...preload,'apps/cli/contractguard.ts',...args],{
    env:{...process.env,GEMINI_API_KEY:'mock-only'},windowsHide:true,timeout:30_000,encoding:'utf8'});
  assert.ifError(result.error);
  return result;
}

test('CLI keeps the original report and exit code with impact, simulated Gemini, or unavailable coverage', () => {
  for (const path of [registry,'missing.json']) {
    const proc = cli([...files,'--format','json','--consumers',path,'--explain'],true);
    assert.equal(proc.status,1,proc.stderr);
    const {impact,explanations,...core} = JSON.parse(proc.stdout);
    assert.deepEqual(core,report);
    assert.equal(explanations.records[0].status,'available');
    assert.equal(impact.status,path===registry?'analyzed':'unavailable');
    assert.doesNotMatch(explanations.records[0].limitations,/Downstream code and live traffic/);
  }
  for (const [old,next,exit] of [[files[0],files[0],0],['fixtures/comparison/invalid.yaml',files[1],2]] as const) {
    const proc = cli([old,next,'--format','json','--consumers','missing.json']);
    assert.equal(proc.status,exit);
    assert.equal(JSON.parse(proc.stdout).impact.status,'not-applicable');
  }
});

test('CLI shows the conflict in Markdown and protects the registration and consumer files from output writes', async t => {
  const dir = await temporary(t);
  const reg = join(dir,'consumers.json'), src = join(dir,'consumer.ts');
  await writeFile(reg,await readFile(registry));
  await writeFile(src,await readFile('apps/sample-api/consumer.ts'));
  const args = [...files,'--consumers',reg,'--format','markdown'];
  const proc = cli(args);
  assert.equal(proc.status,1);
  assert.match(proc.stdout,/consumer\.ts:11:11.*projectedCredits\(\)/);
  assert.match(proc.stdout,/rejects string values before performing arithmetic/);
  assert.match(proc.stdout,/typeof credits !== 'number' \|\| !Number.isInteger/);
  for (const input of [reg,src]) {
    const before = await readFile(input);
    const r = cli([...args,'--output',input]);
    assert.equal(r.status,2);
    assert.match(r.stderr,/output path/);
    assert.deepEqual(await readFile(input),before);
  }
});
