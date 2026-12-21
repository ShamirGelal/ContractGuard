import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {parse} from 'yaml';
import {compareFiles} from '../../packages/engine/compare.ts';
import {explain} from '../../packages/explanations/index.ts';
import {api,indexMessage,type Row,type Store} from './service.ts';
import {payload,objectKey} from './record.ts';
import {records} from './upload.ts';

const now = 1800000000000;
const settings = {repository:'owner/project',repositoryId:'7',issuer:'issuer-7',client:'app-7',
  bucket:'contractguard-7',retention:30,domain:'https://signin.example'};
const base = 'b'.repeat(40), head = 'c'.repeat(40);
const target = {repository:settings.repository,repositoryId:7,headRepositoryId:9,pull:4,base,head,workflow:base,
  policy:{root:'contracts',entries:['course.json','meter.yaml']}};
const run = {id:'123',attempt:'2'};
const job = {target,run,status:'success'};
const breaking = await compareFiles('fixtures/sample/course-v1.openapi.json','fixtures/sample/course-v2.openapi.json');
const pass = await compareFiles('fixtures/comparison/readings-v1.yaml','fixtures/comparison/readings-compatible.yaml');
const scan = {version:1,target,run,recordedAt:now,baselinePolicy:'base-tip',
  entries:[{path:'course.json',report:breaking},{path:'meter.yaml',report:pass}]};
const batch = await records(job,JSON.stringify(scan),undefined,now);
const claims = {iss:settings.issuer,client_id:settings.client,sub:'viewer',token_use:'access'};
const request = (rawPath='/api/scans',queryStringParameters={},identity=claims)=>({
  rawPath,queryStringParameters,requestContext:{http:{method:'GET'},authorizer:{jwt:{claims:identity}}}
});
function storage() {
  const objects = new Map<string,Buffer>();
  const rows = new Map<string,Row>();
  const store:Store = {
    async insert(row) {if (!rows.has(row.summary.id)) rows.set(row.summary.id,row);},
    async item(id) {return rows.get(id);},
    async read(key,range) {
      const body = objects.get(key);
      if (!body) throw Error('Unavailable');
      if (!range) return body;
      const [start,end] = range.slice(6).split('-').map(Number);
      return body.subarray(start,end+1);
    },
    async page(after,min) {
      const keys = [...rows.keys()].filter(id=>id>=min && (!after || id<after)).sort().reverse();
      return {rows:keys.slice(0,1).map(key=>rows.get(key)!),cursor:keys.length>1?keys[0]:undefined};
    }
  };
  function deliver(entry=batch[0],bucket=settings.bucket) {
    const {key,bytes} = payload(entry,settings);
    objects.set(key,bytes);
    return JSON.stringify({Records:[{s3:{bucket:{name:bucket},object:{key,size:bytes.length}}}]});
  }
  return {objects,rows,store,deliver};
}

test('one multi-contract fork PR produces two ordered, authenticated dashboard entries with the real scan time',async()=>{
  const {store,deliver,rows} = storage();
  for (const entry of batch) {
    const event = deliver(entry);
    await indexMessage(event,settings,store,now);
    await indexMessage(event,settings,store,now+20000);
  }
  assert.equal(rows.size,2);
  const page = JSON.parse((await api(request(),settings,store,now)).body);
  assert.equal(page.live,true);
  assert.equal(page.demo,false);
  assert.equal(page.scans[0].decision,'pass');
  assert.equal(page.scans[0].time,now);
  assert.ok(!('report' in page.scans[0]));
  const next = JSON.parse((await api(request('/api/scans',{cursor:page.cursor}),settings,store,now)).body);
  assert.equal(next.cursor,undefined);
  const [summary] = next.scans;
  assert.equal(summary.path,'contracts/course.json');
  assert.equal(summary.breaking,1);
  assert.deepEqual(summary.revision,{pull:4,base,head});
  assert.deepEqual(summary.run,run);
  const detail = await api(request('/api/scans/'+summary.id),settings,store,now);
  assert.equal(JSON.parse(Buffer.from(detail.body,'base64').toString()).report.findings[0].ruleId,'CG014');
  const rerun = {...run,attempt:'3'};
  const again = await records({...job,run:rerun},JSON.stringify({...scan,run:rerun}),undefined,now);
  assert.notEqual(again[0].id,batch[0].id);
  const replay = await records(job,JSON.stringify(scan),undefined,now+5000);
  assert.equal(replay[0].id,batch[0].id);
});

test('target and run substitutions are rejected, missing or unrelated guidance cannot suppress findings',async()=>{
  for (const change of [{target:{...target,head:base}},{target:{...target,repositoryId:77}},
    {run:{...run,attempt:'1'}},{entries:scan.entries.slice(1)},{recordedAt:null},{recordedAt:now+86400000}]) {
    await assert.rejects(records(job,JSON.stringify({...scan,...change}),undefined,now));
  }
  const guidance = await explain(breaking.findings,undefined);
  const advice = {...guidance,target,run,records:guidance.records.map(r=>({...r,path:'course.json'}))};
  const result = await records(job,JSON.stringify(scan),JSON.stringify(advice),now);
  assert.equal(result[0].report.explanations?.records[0].status,'unavailable');
  assert.equal(result[0].report.decision,'fail');
  const mismatch = await records(job,JSON.stringify(scan),JSON.stringify({...advice,run:{id:'124',attempt:'1'}}),now);
  assert.equal(mismatch[0].report.explanations,undefined);
  assert.equal(mismatch[0].report.decision,'fail');
});

test('missing artifacts can only become explicit failed scans',async()=>{
  await assert.rejects(records(job));
  const failed = await records({...job,status:'failure'},undefined,undefined,now);
  assert.equal(failed.length,2);
  for (const {report} of failed) {
    assert.equal(report.decision,'incomplete');
    assert.equal(report.analysis,'error');
    assert.equal(report.compatibility,'unknown');
    assert.equal(report.diagnostics[0].code,'workflow');
  }
});

test('cross-pool, expired, malformed and unindexed evidence is inaccessible',async()=>{
  const {store,deliver,objects} = storage();
  const path = '/api/scans/'+batch[0].id;
  const event = deliver();
  assert.equal((await api(request(path),settings,store,now)).statusCode,404);
  await assert.rejects(indexMessage(deliver(batch[0],'other'),settings,store,now));
  await assert.rejects(indexMessage(event,{...settings,repositoryId:'8'},store,now));
  await assert.rejects(indexMessage(event,{...settings,repository:'other/owner'},store,now));
  await indexMessage(event,settings,store,now);
  for (const patch of [{iss:'other'},{client_id:'untrusted'},{sub:''},{token_use:'id'}]) {
    for (const route of ['/api/scans',path]) {
      assert.equal((await api(request(route,{},{...claims,...patch}),settings,store,now)).statusCode,403);
    }
  }
  assert.equal((await api(request(path),settings,store,now+30*86400000)).statusCode,404);
  assert.equal((await api(request('/api/scans',{cursor:'../'}),settings,store,now)).statusCode,400);
  assert.equal((await api(request('/api/scans/../../secret'),settings,store,now)).statusCode,404);
  assert.equal((await api(request(path,{part:'1'}),settings,store,now)).statusCode,416);
  objects.clear();
  await assert.rejects(indexMessage(event,settings,store,now));
  await assert.rejects(api(request(path),settings,store,now));
});

test('large reports are served in bounded parts with no split-character corruption',async()=>{
  const {store,deliver,objects} = storage();
  const entry = structuredClone(batch[0]);
  entry.report.findings[0].reason = '€'.repeat(1200000);
  await indexMessage(deliver(entry),settings,store,now);
  const parts = [];
  for (const part of ['0','1']) {
    const response = await api(request('/api/scans/'+entry.id,{part}),settings,store,now);
    assert.equal(response.statusCode,200);
    assert.equal((response.headers as Record<string,string>)['x-report-parts'],'2');
    assert.ok(response.body.length<5*1024*1024);
    parts.push(Buffer.from(response.body,'base64'));
  }
  assert.deepEqual(Buffer.concat(parts),objects.get(objectKey(settings,entry.id)));
});

test('history is isolated from publishing and only the trusted archive job has OIDC',async()=>{
  const {jobs} = parse(await readFile('.github/workflows/contractguard-pr.yml','utf8'));
  assert.deepEqual(jobs.publish.needs,['prepare','scan']);
  assert.deepEqual(jobs.history.needs,['prepare','scan']);
  assert.equal(jobs.history.environment,'contractguard-history');
  assert.equal(jobs.history.permissions['id-token'],'write');
  assert.equal(jobs.history.permissions.checks,undefined);
  for (const job of [jobs.prepare,jobs.scan,jobs.publish]) assert.equal(job.permissions['id-token'],undefined);
  const inputs = jobs.history.steps.filter((step:{uses?:string})=>step.uses?.startsWith('actions/download-artifact'));
  assert.equal(inputs.length,2);
  assert.deepEqual(inputs.map((step:any)=>step.with['artifact-ids']),['$'+'{{ needs.scan.outputs.evidence }}','$'+'{{ needs.scan.outputs.advice }}']);
});
