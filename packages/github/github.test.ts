import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { runStage } from './actions.ts';
import { explainScan } from './explain.ts';
import { GitHub } from './api.ts';
import { beginCheck, currentTarget, finishCheck, name } from './check.ts';
import { encode, preview, publication } from './presentation.ts';
import { scan } from './scan.ts';
import { config } from './snapshot.ts';

const base = '1'.repeat(40), head = '2'.repeat(40);
const repo = 'sample/provider';
const policy = config({root:'fixtures/sample', entries:['course-v1.openapi.json']});
const path = policy.entries[0];
const target = {repository:repo, repositoryId:10, pull:3, headRepositoryId:20, base, head, workflow:base, policy};
const run = {id:'99', attempt:'1'};
const details = 'https://github.com/sample/provider/actions/runs/99/attempts/1';
const versions = await Promise.all([1,2].map(n => readFile('fixtures/sample/course-v' + n + '.openapi.json','utf8')));
const [old, changed] = versions;
const hash = (s: string) => createHash('sha1').update(s).digest('hex');
const response = (body: unknown, status=200) => new Response(JSON.stringify(body), {status});
const link = (path:string, sha:string) => ({type:'tree', mode:'040000', path, sha});

// The contributor's branch and scripts never need to exist on disk. Model only
// the GitHub REST resources the integration is allowed to use.
function fixture(before: Record<string,string>, after: Record<string,string>) {
  const objects = new Map<string,any>();
  for (const [sha, files] of [[base,before],[head,after]] as const) {
    const top = hash('top'+sha), middle = hash('middle'+sha), root = hash('root'+sha);
    objects.set('/git/commits/'+sha, {sha,tree:{sha:top}});
    objects.set('/git/trees/'+top, {sha:top,truncated:false,tree:[link('fixtures',middle)]});
    objects.set('/git/trees/'+middle, {sha:middle,truncated:false,tree:[link('sample',root)]});
    const tree = Object.entries(files).map(([filename,text]) => {
      const data = Buffer.from(text);
      const blob = hash('blob '+data.length+'\0'+text);
      objects.set('/git/blobs/'+blob, {sha:blob,size:data.length,encoding:'base64',content:data.toString('base64')});
      return {path:filename,mode:'100644',type:'blob',sha:blob,size:data.length};
    });
    objects.set('/git/trees/'+root+'?recursive=1', {sha:root,truncated:false,tree});
  }
  const pr = {number:3, state:'open', base:{sha:base,repo:{id:10,full_name:repo},ref:'main'}, head:{sha:head,repo:{id:20}}};
  const state = {check:null as any, posts:0, patches:0, loseCreate:false, failPatch:false, paths:[] as string[]};
  const fetcher: typeof fetch = async (url, options) => {
    const prefix = 'https://api.github.com/repos/'+repo;
    assert.ok(String(url).startsWith(prefix+'/'));
    const route = String(url).slice(prefix.length);
    state.paths.push(route);
    if (objects.has(route)) return response(objects.get(route));
    if (route === '/pulls/3') return response(pr);
    if (route.startsWith('/pulls?state=open&base=main')) return response([pr]);
    if (route.startsWith('/commits/'+head+'/check-runs?')) return response({check_runs:state.check?[state.check]:[]});
    if (route === '/check-runs' && options?.method === 'POST') {
      const body = JSON.parse(String(options.body));
      assert.equal(body.head_sha,head);
      state.posts++;
      state.check = {...body,id:42,app:{slug:'github-actions'}};
      if (state.loseCreate) return response({},503);
      return response(state.check,201);
    }
    assert.equal(route,'/check-runs/42');
    if (options?.method === 'PATCH') {
      state.patches++;
      if (state.failPatch) return response({},503);
      state.check = {...state.check,...JSON.parse(String(options.body))};
    }
    return response(state.check);
  };
  const api = new GitHub(repo, 'fixture', fetcher, async () => {});
  const latest = () => currentTarget(api,repo,10,3,base,policy);
  return {objects, state, pr, api, latest, fetcher};
}

test('publishes compatible, unchanged and breaking fork comparisons at the actual head', async () => {
  const wider = JSON.parse(old);
  wider.paths['/courses/{courseId}'].get.parameters.push({name:'extra',in:'query',schema:{type:'string'}});
  for (const [next, verdict] of [[JSON.stringify(wider),'success'], [old,'success'], [changed,'failure']]) {
    const f = fixture({[path]:old},{[path]:next,'malicious.js':'throw new Error("never run")'});
    assert.deepEqual(await f.latest(),target);
    const id = await beginCheck(f.api,target,details);
    const report = await scan(f.api,target);
    const result = publication(target,run,encode(preview(report,run)));
    assert.equal(await finishCheck(f.api,id,target,f.latest,result,details),verdict);
    assert.equal(f.state.check.head_sha,head);
    assert.equal(f.state.check.name,name);
    assert.ok(result.summary.includes(head) && result.summary.includes(base));
    assert.match(result.summary,/1\/1 baseline operations/);
    assert.equal(f.state.paths.filter(p => p.startsWith('/git/blobs/')).length,2);
    if (next === changed) {
      assert.match(result.summary,/CG014.*credits.*integer.*string/);
      assert.match(result.summary,/Previous \| New \| Suggested action/);
      assert.match(result.summary,/Keep credits as an integer/);
      assert.doesNotMatch(result.summary,/AI suggestion|consumerAction/);
      assert.equal(report.entries[0].report.exitCode,1);
    }
  }
});

test('malformed YAML, unsupported OpenAPI, new, deleted and missing entries block success', async () => {
  const entry = 'provider.yaml';
  for (const [a,b,code] of [[old,'openapi: [','invalid'],[old,old.replace('3.0.3','3.1.0'),'unsupported'],
    [old,'','deleted'],['',old,'first-baseline'],['','','missing']]) {
    const f = fixture(a ? {[entry]:a} : {}, b ? {[entry]:b} : {});
    const selected = {...target,policy:{root:policy.root,entries:[entry]}};
    const report = await scan(f.api,selected);
    assert.equal(report.entries[0].report.diagnostics[0].code,code);
    assert.equal(report.entries[0].report.exitCode,2);
    assert.equal(publication(selected,run,encode(preview(report,run))).conclusion,'failure');
  }
});

test('a change confined to a referenced file is checked alongside unchanged entries', async () => {
  const spec = JSON.parse(old);
  spec.paths['/courses/{courseId}'].get.responses['200'].content['application/json'].schema = {$ref:'nested/model.yaml'};
  const common = {[path]:JSON.stringify(spec),'other.json':old};
  const f = fixture({...common,'nested/model.yaml':'type: integer'},{...common,'nested/model.yaml':'type: string'});
  const selected = {...target,policy:{root:policy.root,entries:[path,'other.json']}};
  const result = await scan(f.api,selected);
  assert.equal(result.entries[0].report.findings[0].ruleId,'CG014');
  assert.equal(result.entries[1].report.decision,'pass');
  assert.equal(publication(selected,run,encode(preview(result,run))).conclusion,'failure');
});

test('traversal, links, truncated trees, excessive sizes and unexpected blob contents fail closed', async () => {
  assert.throws(()=>config({root:'../contracts',entries:['a.json']}));
  assert.throws(()=>config({root:'.',entries:['x.yml','X.yml']}));
  for (const mutation of ['traversal','link','truncated','large','digest']) {
    const f = fixture({[path]:old},{[path]:changed});
    const dir = f.objects.get('/git/trees/'+hash('root'+head)+'?recursive=1');
    const file = dir.tree[0];
    if (mutation === 'traversal') file.path = '../escape.json';
    if (mutation === 'link') file.mode = '120000';
    if (mutation === 'truncated') dir.truncated = true;
    if (mutation === 'large') file.size = 1_048_577;
    if (mutation === 'digest') f.objects.get('/git/blobs/'+file.sha).content = Buffer.alloc(file.size).toString('base64');
    const result = await scan(f.api,target);
    assert.equal(result.entries[0].report.diagnostics[0].code,'snapshot');
    assert.equal(publication(target,run,encode(preview(result,run))).conclusion,'failure');
  }
});

test('publisher rejects a different run, revision, path, malformed summary and false success', async () => {
  const f = fixture({[path]:old},{[path]:changed});
  const packet = preview(await scan(f.api,target),run);
  assert.throws(()=>publication(target,{...run,attempt:'2'},encode(packet)));
  assert.throws(()=>publication({...target,head:base},run,encode(packet)));
  assert.throws(()=>publication(target,run,'x'.repeat(100_001)));
  for (const fields of [{path:'other.json'},{lines:['bad\n::error::injection']},{decision:'pass'},{breaking:-1},{matched:2}]) {
    assert.throws(()=>publication(target,run,encode({...packet,rows:[{...packet.rows[0],...fields}]})));
  }
  const [row] = packet.rows;
  for (const change of [{operation:'GET /x\n## forged'}, {action:'x'.repeat(161)}, {classification:'review'}, {previous:{}}]) {
    const changes = [{...row.changes[0],...change}];
    assert.throws(()=>publication(target,run,encode({...packet,rows:[{...row, changes}]})));
  }
  row.changes[0].subject = 'x`|[open](url)`';
  assert.match(publication(target,run,encode(packet)).summary,/x\\u0060\\u007c/);
});

test('duplicate delivery and a lost create response reconcile to one check and one result', async () => {
  const f = fixture({},{});
  f.state.loseCreate = true;
  assert.equal(await beginCheck(f.api,target,details),42);
  assert.equal(await beginCheck(f.api,target,details),42);
  assert.equal(f.state.posts,1);
  const good = {conclusion:'success' as const,title:'Complete',summary:'All compatible'};
  for (let i=0;i<2;i++) assert.equal(await finishCheck(f.api,42,target,f.latest,good,details),'success');
  assert.equal(f.state.patches,1);
});

test('stale head, advanced base and closed PR cancel only the original check', async () => {
  for (const move of ['head','base','closed']) {
    const f = fixture({},{});
    const id = await beginCheck(f.api,target,details);
    if (move === 'closed') f.pr.state = 'closed';
    else if (move === 'base') f.pr.base.sha = '4'.repeat(40);
    else f.pr.head.sha = '3'.repeat(40);
    const good = {conclusion:'success' as const,title:'Complete',summary:'All compatible'};
    assert.equal(await finishCheck(f.api,id,target,f.latest,good,details),'cancelled');
    assert.equal(f.state.check.head_sha,head);
  }
});

test('publication failures exhaust bounded retries and a foreign check cannot be updated', async () => {
  const f = fixture({},{});
  const id = await beginCheck(f.api,target,details);
  const good = {conclusion:'success' as const,title:'Complete',summary:'All compatible'};
  f.state.failPatch = true;
  await assert.rejects(finishCheck(f.api,id,target,f.latest,good,details),/503/);
  assert.equal(f.state.patches,3);
  assert.equal(f.state.check.status,'in_progress');
  f.state.check.app.slug = 'unrelated';
  await assert.rejects(finishCheck(f.api,id,target,f.latest,good,details),/ownership/);
  assert.equal(f.state.patches,3);
});

test('rate limits honor bounded delays and credentials stay on the base repository API', async () => {
  const delays: number[] = [];
  let calls = 0;
  const api = new GitHub(repo, 'fixture', async (url, options) => {
    calls++;
    assert.equal(options?.redirect,'error');
    if (calls === 1) return new Response('', {status:429, headers:{'retry-after':'3'}});
    if (calls === 2) return response({number:3});
    return new Response('', {status:403, headers:{'retry-after':'200'}});
  }, async ms => { delays.push(ms); });
  assert.equal((await api.get('/pulls/3')).number,3);
  await assert.rejects(api.get('/pulls/3'),/403/);
  await assert.rejects(api.request('https://example.org/repos/sample/provider/git/trees/1'),/Invalid/);
  await assert.rejects(api.get('/../../outside'),/Invalid/);
  assert.deepEqual(delays,[3000]);
  assert.equal(calls,3);
});

test('workflow pins actions to immutable commits and limits scan credentials to read-only contents', async () => {
  const workflow = parse(await readFile('.github/workflows/contractguard-pr.yml','utf8'));
  const trigger = parse(await readFile('.github/workflows/contractguard.yml','utf8'));
  assert.ok(trigger.on.pull_request_target.types.includes('synchronize'));
  assert.deepEqual(trigger.on.push.branches,['main']);
  assert.deepEqual(workflow.jobs.scan.permissions,{contents:'read'});
  const steps = workflow.jobs.scan.steps;
  const advice = steps.findIndex((s:any) => s.id === 'guidance');
  assert.ok(advice > steps.findIndex((s:any) => s.uses?.startsWith('actions/upload-artifact@')));
  assert.match(steps[advice].if,/vars.CONTRACTGUARD_EXPLAIN == 'true' && needs.prepare.outputs.sameRepository == 'true'/);
  assert.equal(steps[advice]['continue-on-error'],true);
  assert.equal(steps[advice+1]['continue-on-error'],true);
  assert.equal(steps[advice].env.GH_TOKEN,undefined);
  assert.equal(trigger.jobs.check.secrets.gemini_key, '${{ secrets.CONTRACTGUARD_GEMINI_KEY }}');
  assert.equal(workflow.on.workflow_call.secrets.gemini_key.required, false);
  assert.equal(steps[advice].env.GEMINI_API_KEY, '${{ secrets.gemini_key }}');
  for (const job of [trigger.jobs.discover,...Object.values<any>(workflow.jobs)]) {
    for (const step of job.steps) {
      if (step.id !== 'guidance') assert.ok(!JSON.stringify(step).includes('gemini_key'));
      if (step.uses) assert.match(step.uses,/@[a-f0-9]{40}$/);
      if (step.uses?.startsWith('actions/checkout@')) {
        assert.equal(step.with.ref,'$'+'{{ github.workflow_sha }}');
        assert.equal(step.with['persist-credentials'],false);
      }
      if (step.run) assert.ok(!step.run.includes('$'+'{{'));
    }
  }
});

test('Actions stage outputs connect discovery, preparation, archived evidence and publication', async t => {
  const f = fixture({[path]:old},{[path]:changed});
  const temp = await mkdtemp(join(tmpdir(),'cg-workflow-'));
  const original = process.env;
  t.after(async () => { process.env = original; await rm(temp,{recursive:true,force:true}); });
  t.mock.method(globalThis,'fetch',f.fetcher);
  process.env = {...original, GITHUB_REPOSITORY:repo, GITHUB_REPOSITORY_ID:'10', PR_NUMBER:'3',
    GH_TOKEN:'fixture', TRUSTED_SHA:base, GITHUB_RUN_ID:run.id, GITHUB_RUN_ATTEMPT:run.attempt,
    GITHUB_OUTPUT:join(temp,'outputs'), GITHUB_EVENT_NAME:'pull_request_target', GITHUB_EVENT_PATH:join(temp,'event'),
    RUNNER_TEMP:temp, GITHUB_STEP_SUMMARY:join(temp,'summary')};
  await writeFile(join(temp,'event'), JSON.stringify({repository:{id:10},number:3}));
  const outputs = async () => Object.fromEntries((await readFile(join(temp,'outputs'),'utf8')).trim().split('\n').map(line=>line.split('=')));
  await runStage('discover');
  assert.equal((await outputs()).pulls,'[3]');
  process.env.GITHUB_EVENT_NAME = 'push';
  process.env.GITHUB_REF = 'refs/heads/main';
  await runStage('discover');
  assert.equal((await outputs()).pulls,'[3]');
  await runStage('prepare');
  const prepared = await outputs();
  assert.equal(prepared.sameRepository,'false');
  process.env.EXPECTED_TARGET = prepared.target;
  process.env.CHECK_ID = prepared.check;
  await runStage('scan');
  const artifact = JSON.parse(await readFile(join(temp,'contractguard-report.json'),'utf8'));
  assert.equal(artifact.target.head,head);
  assert.equal(artifact.entries[0].report.findings[0].ruleId,'CG014');
    const {records} = await import('../../apps/history/upload.ts');
    const preparedTarget = JSON.parse(Buffer.from(prepared.target,'base64url').toString());
    const [stored] = await records({target:preparedTarget,run:artifact.run,status:'success'},JSON.stringify(artifact));
    assert.equal(stored.time,artifact.recordedAt);
    assert.equal(stored.revision.head,head);
    assert.equal(stored.report.decision,'fail');
  await assert.rejects(explainScan(), /Untrusted explanation target/);
  process.env.SCAN_PACKET = (await outputs()).packet;
  process.env.SCAN_STATUS = 'success';
  await runStage('publish');
  assert.equal(f.state.check.conclusion,'failure');
  assert.match(f.state.check.output.summary,/credits/);
  process.env.SCAN_STATUS = 'failure';
  await assert.rejects(runStage('publish'),/Integration incomplete/);
  assert.match(f.state.check.output.title,/integration incomplete/);
});

test('same-repository guidance is separate from the required check and original artifact', async t => {
  const temp = await mkdtemp(join(tmpdir(),'cg-guidance-'));
  const original = process.env;
  t.after(async () => { process.env = original; await rm(temp,{recursive:true,force:true}); });
  const same = {...target, headRepositoryId:target.repositoryId};
  const f = fixture({[path]:old},{[path]:changed});
  const report = await scan(f.api,same);
  const source = join(temp,'contractguard-report.json');
  const evidence = JSON.stringify({...report,run});
  const packet = encode(preview(report,run));
  await writeFile(source,evidence);
  process.env = {...original, GITHUB_REPOSITORY_ID:'10', PR_NUMBER:'3', EXPECTED_TARGET:encode(same),
    TRUSTED_SHA:base, GITHUB_RUN_ID:run.id, GITHUB_RUN_ATTEMPT:run.attempt, GEMINI_API_KEY:'fixture-only',
    RUNNER_TEMP:temp, GITHUB_STEP_SUMMARY:join(temp,'summary')};
  let calls = 0;
  t.mock.method(globalThis,'fetch',async () => {
    calls++;
    return response({error:'private failure detail',decision:'pass'},401);
  });
  await explainScan();
  assert.equal(calls,1);
  const guidance = JSON.parse(await readFile(join(temp,'contractguard-explanations.json'),'utf8'));
  assert.equal(guidance.provider,'gemini');
  assert.equal(guidance.records[0].path,path);
  assert.equal(guidance.records[0].fingerprint,report.entries[0].report.findings[0].fingerprint);
  assert.equal(guidance.records[0].status,'unavailable');
  const summary = await readFile(join(temp,'summary'),'utf8');
  assert.match(summary,/explanation unavailable/);
  assert.match(summary,/Breaking change.*GET \/courses\/\{courseId\}.*credits.*Recommended fix.*Keep credits as an integer/s);
  assert.match(summary,/Illustrative example.*"33"/s);
  assert.doesNotMatch(summary,/private failure detail|fixture-only/);
  assert.equal(await readFile(source,'utf8'),evidence);
  assert.equal(publication(same,run,packet).conclusion,'failure');
});

test('successful PR guidance ranks the provider fix locally and never enters the published check', async t => {
  const temp = await mkdtemp(join(tmpdir(),'cg-guidance-success-'));
  const original = process.env;
  t.after(async () => { process.env = original; await rm(temp,{recursive:true,force:true}); });
  const same = {...target, headRepositoryId:target.repositoryId};
  const f = fixture({[path]:old},{[path]:changed});
  const report = await scan(f.api,same);
  await writeFile(join(temp,'contractguard-report.json'),JSON.stringify({...report,run}));
  process.env = {...original, GITHUB_REPOSITORY_ID:'10', PR_NUMBER:'3', EXPECTED_TARGET:encode(same),
    TRUSTED_SHA:base, GITHUB_RUN_ID:run.id, GITHUB_RUN_ATTEMPT:run.attempt, GEMINI_API_KEY:'fixture-only',
    RUNNER_TEMP:temp, GITHUB_STEP_SUMMARY:join(temp,'summary')};
  let sent = '';
  t.mock.method(globalThis,'fetch',async (_url: unknown, init: RequestInit) => {
    sent = String(init.body);
    const body = JSON.parse(sent);
    const {findingId} = JSON.parse(body.input.slice(10,-11));
    const text = JSON.stringify({findingId,possibleImpact:'Clients may concatenate text when adding values.',
      consumerAction:'Test client arithmetic with string values.'});
    return response({object:'interaction',model:body.model,status:'completed',
      steps:[{type:'model_output',content:[{type:'text',text}]}]});
  });
  await explainScan();
  assert.doesNotMatch(sent,/courses|credits|fixture-only|course-v1/);
  const summary = await readFile(join(temp,'summary'),'utf8');
  assert.match(summary,/credits.*Clients may concatenate.*Recommended fix.*Keep credits.*Alternative.*Consumer migration.*Test client arithmetic/s);
  assert.doesNotMatch(summary,/findingId|typeChange|fixture-only/);
  const check = publication(same,run,encode(preview(report,run)));
  assert.equal(check.conclusion,'failure');
  assert.doesNotMatch(check.summary,/concatenate|Test client arithmetic/);
});
