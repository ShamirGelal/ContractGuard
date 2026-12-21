import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {compareFiles} from '../../packages/engine/compare.ts';
import {analyzeConsumers} from '../../packages/dependency-analysis/index.ts';
import {explain} from '../../packages/explanations/index.ts';
import {catalog,day,filter,maxBytes,readReports,sourceUrl,type Catalog} from './reports.ts';
import {dashboard,readDirectory} from './server.ts';

const report = await compareFiles('fixtures/sample/course-v1.openapi.json','fixtures/sample/course-v2.openapi.json');
const meter = 'fixtures/comparison/readings-v1.yaml';
const time = new Date(2026,11,20,10).getTime();
function file(data: unknown, lastModified = time) {
  const body = JSON.stringify(data);
  return {size:Buffer.byteLength(body),lastModified,text:async()=>body};
}
const path = 'course-v1.openapi.json';
const base = 'a'.repeat(40), head = 'b'.repeat(40);
const target = {repository:'sample/provider',repositoryId:10,headRepositoryId:20,pull:38,
  base,head,workflow:base,policy:{root:'fixtures/sample',entries:[path,'other.json']}};
const run = {id:'123',attempt:'1'};
const artifact = {version:1,target,run,entries:[{path,report},{path:'other.json',report}]};

test('CLI report round-trips consumer traces and offline guidance without any policy inference',async()=>{
  const impact = await analyzeConsumers('fixtures/impact/flow/consumers.json',report.findings);
  const explanations = await explain(report.findings,undefined);
  const result = {...report,impact,explanations};
  const {entries,skipped} = await readReports([file(result)]);
  assert.equal(skipped,0);
  assert.deepEqual(entries[0].report,JSON.parse(JSON.stringify(result)));
  assert.equal(entries[0].report.impact?.consumers[0].matches[0].file,'view.ts');
  assert.equal(entries[0].report.explanations?.records[0].status,'unavailable');
  assert.equal(catalog(entries).scans[0].decision,'fail');
});

test('partial results retain both classes, and warnings alone can pass',async()=>{
  const partial = await compareFiles(meter,'fixtures/dashboard/readings-partial.yaml');
  const review = await compareFiles(meter,'fixtures/dashboard/readings-review.yaml');
  const invalid = await compareFiles(meter,'fixtures/comparison/invalid.yaml');
  const {entries} = await readReports([file(review,time-1),file(invalid,time-2),file(partial)]);
  const {scans} = catalog(entries);
  assert.deepEqual(scans.map(s=>[s.analysis,s.compatibility,s.decision,s.breaking,s.review]),[
    ['partial','breaking','incomplete',2,2],['complete','compatible','pass',0,1],['invalid','unknown','incomplete',0,0]
  ]);
  assert.deepEqual(filter(scans,'','2026-12-20','2026-12-20','','partial','review'),[scans[0]]);
  assert.deepEqual(filter(scans,'','2026-12-21',''),[]);
  assert.deepEqual(filter(scans,'','','','','','breaking'),[scans[0]]);
});

test('GitHub contracts use the configured root, distinct entries, revision links and PR search',async()=>{
  const {entries} = await readReports([file(artifact),file(report)]);
  const {scans} = catalog(entries);
  assert.equal(new Set(scans.map(s=>s.id)).size,3);
  assert.equal(filter(scans,target.repository,day(time),'','#38').length,2);
  assert.equal(filter(scans,'','','',head.slice(0,9)).length,2);
  assert.equal(filter(scans,'','','','OTHER.json').length,1);
  assert.equal(sourceUrl(entries[0].repository,entries[0].revision!.head,entries[0].path),
    'https://github.com/sample/provider/blob/'+head+'/fixtures/sample/course-v1.openapi.json');
  assert.equal(sourceUrl(target.repository,base,'docs/foo #1.json',4),
    'https://github.com/sample/provider/blob/'+base+'/docs/foo%20%231.json#L4');
  assert.equal(sourceUrl(target.repository,'main',path),undefined);
  assert.equal(sourceUrl(target.repository,base,'../token'),undefined);
  assert.equal(sourceUrl('sample/..',base,path),undefined);
  assert.equal(sourceUrl('attacker.test?url=x',base,path),undefined);
});

test('guidance joins on run, target, path and fingerprint, independent of input order',async()=>{
  const batch = await explain(report.findings,undefined);
  const guidance = {...batch,target,run,records:batch.records.map(r=>({...r,path}))};
  const {entries,skipped} = await readReports([
    file({...guidance,run:{...run,attempt:'2'}}),file({...guidance,target:{...target,head:base}}),
    file({...guidance,records:[{...guidance.records[0],fingerprint:'unknown'}]}),
    file({...guidance,records:[{...guidance.records[0],path:'wrong.json'}]}),
    file(guidance),file(artifact)
  ]);
  assert.equal(skipped,4);
  assert.equal(entries[0].report.explanations?.records[0].fingerprint,report.findings[0].fingerprint);
  assert.equal(entries[1].report.explanations?.records.length,0);
});

test('rejects malformed evidence, unsupported versions and oversized files without losing valid data',async()=>{
  let read = false;
  const {entries,skipped} = await readReports([
    {...file(report),size:maxBytes+1,text:async()=>{read=true; return ''}},
    file({reportVersion:'2'}),file({...report,findings:[{...report.findings[0],reason:{}}]}),
    file({...report,impact:{version:1,status:'partial',consumers:[{}]}}),
    file({...report,explanations:{version:1}}),file(null),file(report)
  ]);
  assert.equal(read,false);
  assert.equal(skipped,6);
  assert.equal(entries.length,1);
});

test('directory snapshots isolate API access, including direct detail requests',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'cg-web-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.deepEqual(await readDirectory(dir),{entries:[],skipped:0});
  await writeFile(join(dir,'report.json'),JSON.stringify(report));
  await writeFile(join(dir,'bad.json'),'{');
  await writeFile(join(dir,'.env'),'private');
  const {entries,skipped} = await readDirectory(dir);
  assert.equal(skipped,1);
  assert.equal(entries.length,1);
  const server = dashboard(entries,skipped,false,'session-a').listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await once(server,'listening');
  const address = server.address();
  assert.ok(address && typeof address!=='string');
  const get = (path:string,token='session-a',headers={})=>fetch('http://127.0.0.1:'+address.port+path,
    {headers:{Authorization:'Bearer '+token,...headers}});
  const url = '/api/scans/'+entries[0].id;
  assert.equal((await get('/api/scans','')).status,401);
  assert.equal((await get(url,'session-b')).status,401);
  assert.equal((await get(url,'session-a',{Origin:'https://unrelated.example'})).status,403);
  assert.equal((await get('/api/scans/other')).status,404);
  assert.equal((await get('/.env')).status,404);
  assert.equal((await get('/assets/%2e%2e%2f.env')).status,404);
  const response = await get('/api/scans');
  assert.equal(response.headers.get('cache-control'),'no-store');
  const index = await response.json() as Catalog;
  assert.equal(index.scans.length,1);
  assert.equal('report' in index.scans[0],false);
  assert.deepEqual(await (await get(url)).json(),entries[0]);
});
