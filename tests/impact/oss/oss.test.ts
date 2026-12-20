import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hash } from '../../../packages/dependency-analysis/registration.ts';
import test from 'node:test';
import { checkedLabels, score, summarize, meetsTarget, type Labels } from './score.ts';
import { snapshots, sourceURL, verify, github, immich, linkedPins, holdoutPins, validationPins, replicationPins,
  independentPins } from './snapshots.ts';
import independent from './independent.json' with {type:'json'};
import independentManifest from './independent-pins.json' with {type:'json'};
import validation from './validation.json' with {type:'json'};
import replication from './replication.json' with {type:'json'};
import manifest from './replication-pins.json' with {type:'json'};
import { adapters } from './registrations.ts';
import type { Challenge } from './contracts.ts';
import type { Match } from '../../../packages/dependency-analysis/report.ts';
import original from './labels.json' with {type:'json'};
import extra from './followup.json' with {type:'json'};
import fresh from './holdout.json' with {type:'json'};
import reference from './baseline.json' with {type:'json'};

test('the recall floor also requires precision, real denominators and clean controls', () => {
  const edge = {precision:0.95,recall:0.90,falseControls:0};
  assert.ok(meetsTarget(edge));
  for (const change of [{recall:0.8999},{precision:0.9499},{falseControls:1},{recall:null},{precision:null}]) {
    assert.ok(!meetsTarget({...edge,...change}));
  }
});

test('independent evaluation freezes the same sites and uses new owners and new source files', () => {
  const digest = (file:string)=>hash(readFileSync(new URL(file,import.meta.url),'utf8').replaceAll('\r\n','\n'));
  assert.equal(digest('independent.json'),'1c3c4239fcc91bf272bb528817a5040917a7f1bd045e5cb8e8af1ad06afc514a');
  assert.equal(digest('independent-pins.json'),'1ae9ba8f8ca832b0c03baad8adc0ab3becc9c6a15101b458296a56354247169a');
  checkedLabels(independent);
  const prior = [...linkedPins,...holdoutPins,...validationPins,...replicationPins];
  const owner = (name:string)=>name.split('/')[0].toLowerCase();
  const seen = new Set(prior.map(p=>owner(p.repository)));
  const hashes = new Set(prior.flatMap(p=>Object.values(p.files)));
  assert.equal(independentPins.length,16);
  assert.deepEqual(independentPins.map(p=>p.repository).sort(),Object.keys(independent).sort());
  for (const [i,p] of independentPins.entries()) {
    assert.ok(!seen.has(owner(p.repository)) && !adapters[p.repository]);
    seen.add(owner(p.repository));
    assert.deepEqual(Object.keys(independentManifest[i].files).sort(),Object.keys(independent[p.repository]).sort());
    for (const [file,sha] of Object.entries(p.files)) {
      assert.ok(!hashes.has(sha));
      sourceURL(p,file);
    }
  }
  const files = Object.values(independent).flatMap(repo=>Object.values(repo));
  assert.equal(files.length,25);
  assert.equal(independentPins.flatMap(p=>Object.keys(p.files)).length,27);
  assert.equal(files.flat().filter(r=>r[2]==='control').length,71);
  assert.equal(files.flat().filter(r=>r[2]!=='control').length,139);
});

test('replication adds 12 distinct clients, labeled files and separate pinned dependencies', () => {
  checkedLabels(replication);
  const seen = new Set([...snapshots,...holdoutPins,...validationPins].map(p=>p.repository.toLowerCase()));
  assert.equal(replicationPins.length,12);
  assert.deepEqual(replicationPins.map(p=>p.repository).sort(),Object.keys(replication).sort());
  let dependencies = 0;
  for (const [i,p] of replicationPins.entries()) {
    const name = p.repository.toLowerCase();
    assert.ok(!seen.has(name) && !adapters[p.repository]);
    seen.add(name);
    const labeled: string[] = Object.keys(replication[p.repository]);
    const helpers = Object.keys(manifest[i].dependencies ?? {});
    assert.deepEqual(Object.keys(manifest[i].files).sort(),labeled.sort());
    assert.deepEqual(Object.keys(p.files).sort(),[...labeled,...helpers].sort());
    for (const file of Object.keys(p.files)) sourceURL(p,file);
    dependencies += helpers.length;
  }
  const files = Object.values(replication).flatMap(project=>Object.values(project));
  assert.equal(files.length,23);
  assert.equal(dependencies,4);
  assert.equal(files.flat().filter(r=>r[2]==='control').length,54);
  assert.equal(files.flat().filter(r=>r[2]!=='control').length,75);
});

test('new validation pins are disjoint from both prior cohorts and have no local SDK overrides', () => {
  checkedLabels(validation);
  const previous = new Set([...snapshots,...holdoutPins].map(s=>s.repository));
  assert.equal(validationPins.length,11);
  assert.deepEqual(validationPins.map(p=>p.repository).sort(),Object.keys(validation).sort());
  for (const p of validationPins) {
    assert.ok(!previous.has(p.repository) && !adapters[p.repository]);
    assert.deepEqual(Object.keys(p.files).sort(),Object.keys(validation[p.repository]).sort());
    for (const file of Object.keys(p.files)) sourceURL(p,file);
  }
  const rows = Object.values(validation).flatMap(files=>Object.values(files).flat());
  assert.equal(rows.filter(r=>r[2]==='control').length,34);
  assert.equal(rows.filter(r=>r[2]!=='control').length,47);
});

test('holdout repositories are disjoint, pinned and labeled separately from the reviewed cohort', () => {
  checkedLabels(fresh);
  const known = new Set(snapshots.map(p=>p.repository));
  assert.equal(holdoutPins.length,7);
  assert.deepEqual(holdoutPins.map(p=>p.repository).sort(),Object.keys(fresh).sort());
  for (const pin of holdoutPins) {
    assert.ok(!known.has(pin.repository));
    assert.deepEqual(Object.keys(pin.files).sort(),Object.keys(fresh[pin.repository]).sort());
    for (const file of Object.keys(pin.files)) sourceURL(pin,file);
  }
  const added = linkedPins.flatMap((pin,i)=>{
    assert.equal(pin.revision,snapshots[i].revision);
    assert.equal(pin.repository,snapshots[i].repository);
    return Object.keys(pin.files).filter(f=>!Object.hasOwn(snapshots[i].files,f)).map(f=>sourceURL(pin,f));
  });
  assert.equal(added.length,5);
  assert.equal(reference.reviewed.tp,85);
  assert.equal(reference.reviewed.fn,120);
});

test('published labels have distinct pins for each selected file and immutable public source URLs', () => {
  checkedLabels(original);
  checkedLabels(extra);
  const all: Record<string,Labels> = {...original,...extra};
  assert.equal(Object.keys(all).length,15);
  assert.equal(snapshots.length,16);
  for (const pin of snapshots) {
    for (const file of Object.keys(pin.files)) {
      const url = new URL(sourceURL(pin,file));
      assert.equal(url.hostname,'raw.githubusercontent.com');
      assert.equal(url.pathname,'/'+pin.repository+'/'+pin.revision+'/'+file);
    }
    assert.deepEqual(Object.keys(pin.files).filter(s=>s.endsWith('.ts')).sort(),Object.keys(all[pin.repository]??{}).sort());
    assert.equal(Object.keys(pin.files).some(f=>f.endsWith('.json')),[github,immich].includes(pin.repository));
  }
});

test('changed source, branch heads and traversal paths are refused before scanning', () => {
  const pin = snapshots[0], file = Object.keys(pin.files)[0];
  assert.throws(()=>verify(Buffer.from('changed'),pin.files[file]),/mismatch/);
  assert.throws(()=>sourceURL({...pin,revision:'main'},file),/Invalid/);
  assert.throws(()=>sourceURL({...pin,files:{'../x.ts':'0'.repeat(64)}},'../x.ts'),/Invalid/);
  assert.throws(()=>checkedLabels({sample:{'x.ts':[[1,2,'direct','missing-field']]}}));
});

const labels: Labels = {'x.ts':[[1,3,'direct','getItem','id'],[2,3,'control','id']]};
const lines = new Map([['x.ts',['a.id','b.id']]]);
const op = 'GET /items/{id}';
const challenge: Challenge = {
  bindings:[], findings:[],
  expected:new Map([['f',{id:'getItem',operation:op,rule:'CG014',field:'id',location:'/properties/id'}]])
};
const at = {file:'x.ts',line:1,column:3,function:'show'};
const hit: Match = {...at,operation:op,source:at,fingerprint:'f',category:'field-read',via:'generated-client',
  symbol:'id',property:['id'],snippet:'a.id'};

test('scoring counts a duplicate, a hit on a control, a wrong column and a wrong property as extras', () => {
  const result = score(labels,lines,[hit,hit,{...hit,line:2},{...hit,column:4},{...hit,property:['user','id']}],challenge);
  const summary = summarize([result]);
  assert.equal(summary.tp,1);
  assert.equal(summary.fp,4);
  assert.equal(summary.falseControls,1);
  assert.equal(summary.precision,0.2);
  assert.equal(summary.recall,1);
  assert.throws(()=>score(labels,lines,[{...hit,fingerprint:'unknown'}],challenge));
});

test('an empty result retains all expected misses and has undefined precision', () => {
  const summary = summarize([score(labels,lines,[],challenge)]);
  assert.equal(summary.recall,0);
  assert.equal(summary.fn,1);
  assert.equal(summary.precision,null);
  assert.throws(()=>score(labels,new Map([['x.ts',['wrong']]]),[],challenge));
  assert.throws(()=>score({'x.ts':[...labels['x.ts'],labels['x.ts'][0]]},lines,[],challenge));
});

test('a bracket label points to the opening quote of the exact property', () => {
  const code = new Map([['x.ts',["a['id']"]]]);
  const result = score({'x.ts':[[1,3,'wrapped','getItem','id']]},code,[hit],challenge);
  assert.equal(result.hits.length,1);
  assert.throws(()=>score({'x.ts':[[1,3,'wrapped','getItem','id']]},
    new Map([['x.ts',["a['identifier']"]]]),[],challenge));
});
