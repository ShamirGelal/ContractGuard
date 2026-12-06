import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareFiles } from '../../packages/engine/compare.ts';
import { mutate } from './mutations.ts';
import { match, metrics, regressions, score, summarize, type Key, type Observation, type Row } from './scoring.ts';
import { distribution } from './benchmark.ts';

const key: Key = ['CG014','GET /r','/responses/200'];
const compatible: Observation = { analysis:'complete',compatibility:'compatible',decision:'pass',exitCode:0,
  breaking:[],review:[],diagnostics:[] };
const proved: Observation = {...compatible,compatibility:'breaking',decision:'fail',exitCode:1,breaking:[key]};
const abstention: Observation = {...compatible,analysis:'partial',compatibility:'unknown',decision:'incomplete',exitCode:2,diagnostics:['schema-proof']};
const positive = {analysis:'complete' as const,breaking:[key]};

describe('finding-level ground truth', () => {
  it('accepts a fixed miss and flags new misses, silent passes and missing cases', () => {
    const miss = {id:'bounded',expected:positive,actual:abstention,elapsedMs:1};
    const hit = {...miss,id:'removed',actual:proved};
    expect(regressions([miss,hit],[{...miss,actual:proved},hit])).toEqual([]);
    expect(regressions([miss,hit],[{...miss,actual:compatible},{...hit,actual:abstention}])).toEqual(['bounded','removed']);
    expect(regressions([miss,hit],[miss])).toEqual(['removed']);
  });
  it('matches the rule, operation and exact location together', () => {
    const wrong: Key[] = [['CG014','GET /r','/responses/201'],['CG014','POST /r','/responses/200'],['CG008','GET /r','/responses/200']];
    expect(match([key],wrong)).toMatchObject({tp:[],fn:[key],fp:wrong});
  });
  it('counts a duplicate prediction only once and marks the case as inexact', () => {
    const result = score(positive,{...proved,breaking:[key,key]});
    expect(result.breaking.tp).toEqual([key]);
    expect(result.breaking.duplicates).toBe(1);
    expect(result.exact).toBe(false);
    expect(()=>match([key,key],[])).toThrow(/Duplicate/);
  });
  it('retains a supported miss when the engine abstains and keeps challenge cases visible', () => {
    const rows: Row[] = [
      {id:'hit',expected:positive,actual:proved,elapsedMs:1},
      {id:'miss',expected:positive,actual:abstention,elapsedMs:1},
      {id:'alarm',expected:{analysis:'complete',breaking:[]},actual:proved,elapsedMs:1},
      {id:'unknown',expected:{analysis:'partial',breaking:[],diagnostics:['schema-proof']},actual:abstention,elapsedMs:1}
    ];
    const s = summarize(rows);
    expect(s.breaking).toEqual({tp:1,fp:1,fn:1,precision:0.5,recall:0.5});
    expect(s.perRule.CG014).toEqual(s.breaking);
    expect(s).toMatchObject({cases:4,supported:3,abstained:2,exactMatches:2,failures:['miss','alarm']});
  });
  it('checks warnings, diagnostic codes, exit policy and mixed partial verdicts independently', () => {
    const label = {analysis:'partial' as const,breaking:[key],review:[key],diagnostics:['schema-constraint']};
    const mixed = {...abstention,compatibility:'breaking',breaking:[key],review:[key],diagnostics:['schema-constraint']};
    expect(score(label,mixed).exact).toBe(true);
    expect(score(label,{...mixed,review:[]}).exact).toBe(false);
    expect(score(label,{...mixed,diagnostics:[]}).exact).toBe(false);
    expect(score(label,{...mixed,decision:'pass'}).verdict).toBe(false);
    expect(metrics({tp:0,fp:0,fn:0})).toMatchObject({precision:null,recall:null});
  });
});

describe('controlled inputs and timing', () => {
  it('applies pointer escapes and array insertion without modifying the baseline', () => {
    const original = {'a/b':{'~x':['before']}};
    expect(mutate(original,[['add','/a~1b/~0x/0','left'],['replace','/a~1b/~0x/1','right'],
      ['add','/a~1b/~0x/-','end'],['remove','/a~1b/~0x/1']])).toEqual({'a/b':{'~x':['left','end']}});
    expect(original['a/b']['~x']).toEqual(['before']);
  });
  it('rejects stale and ambiguous patch targets', () => {
    expect(()=>mutate({a:[]},[['replace','/a/0','x']])).toThrow();
    expect(()=>mutate({a:1},[['add','/a',2]])).toThrow();
    expect(()=>mutate({},[['remove','/missing']])).toThrow();
    expect(()=>mutate({},[['remove','/__proto__/bad']])).toThrow();
  });
  it('computes nearest-rank percentiles on all observations', () => {
    expect(distribution([99,1,2,3,4])).toEqual({n:5,p50Ms:3,p95Ms:99,maxMs:99});
    expect(distribution([]).p95Ms).toBeNull();
  });
});

it('compares an unchanged public cookie endpoint and blocks a change to its server URL', async () => {
  const file = 'node_modules/@readme/oas-examples/3.0/json/parameters-cookies.json';
  expect((await compareFiles(file,file)).exitCode).toBe(0);
  const tmp = await mkdtemp(join(tmpdir(),'cg-server-'));
  try {
    const spec = JSON.parse(await readFile(file,'utf8'));
    spec.servers[0].url = '/moved';
    const next = join(tmp,'next.json');
    await writeFile(next,JSON.stringify(spec));
    const changed = await compareFiles(file,next);
    expect(changed.exitCode).toBe(2);
    expect(changed.diagnostics.map(x=>x.code)).toEqual(['server-change']);
  } finally { await rm(tmp,{recursive:true,force:true}); }
});
