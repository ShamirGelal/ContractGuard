import assert from 'node:assert/strict';
import type { Challenge } from './contracts.ts';
import type { Match } from '../../../packages/dependency-analysis/report.ts';

export type Label = [number,number,string,string,string?];
export type Labels = Record<string,Label[]>;
export function checkedLabels(input: unknown): asserts input is Record<string,Labels> {
  assert.ok(input && typeof input==='object');
  for (const project of Object.values(input)) {
    for (const rows of Object.values(project)) {
      assert.ok(Array.isArray(rows) && rows.length>0);
      for (const row of rows) {
        assert.ok(Array.isArray(row) && (row.length===4 || row.length===5));
        assert.ok(Number.isSafeInteger(row[0]) && Number.isSafeInteger(row[1]));
        assert.ok(row.slice(2).every(x=>typeof x==='string' && x.length));
        assert.ok(['sdk','model','direct','control','octokit','request','pagination','wrapped','dynamic','helper','http-wrapper'].includes(row[2]));
        assert.equal(row.length===5,['model','direct','wrapped'].includes(row[2]));
      }
    }
  }
}
export type Site = {file:string; line:number; column:number; kind:string; id:string; field?:string; rule:string};
export type Score = {hits:Site[]; misses:Site[]; extra:Site[]; controls:number; falseControls:number};

export function meetsTarget(summary: {recall:number|null;precision:number|null;falseControls:number}) {
  return summary.recall !== null && summary.recall >= 0.90 &&
    summary.precision !== null && summary.precision >= 0.95 && summary.falseControls === 0;
}

const key = (s: Site) => JSON.stringify([s.file,s.line,s.column,s.id,s.field]);
const position = (s: Site) => JSON.stringify([s.file,s.line,s.column]);
const named = new Set(['sdk','model','direct']);
export function score(labels: Labels, lines: Map<string,string[]>, predictions: Match[], challenge: Challenge): Score {
  const wanted = new Map<string,Site>();
  const controls = new Set<string>();
  const result: Score = {hits:[],misses:[],extra:[],controls:0,falseControls:0};
  const check = new Set<string>();
  assert.deepEqual(Object.keys(labels).sort(),[...lines.keys()].sort());
  for (const [file,rows] of Object.entries(labels)) {
    for (const [line,column,kind,id,field] of rows) {
      const text = lines.get(file)?.[line-1]?.slice(column-1);
      assert.ok(text && line>0 && column>0,'Invalid source location '+file+':'+line);
      const label = {file,line,column,kind,id,field,rule:''};
      assert.ok(!check.has(position(label)),'Duplicate label');
      check.add(position(label));
      if (kind==='control') {
        assert.ok(text.startsWith(id));
        controls.add(position(label));
        continue;
      }
      const target = [...challenge.expected.values()].find(e=>e.id===id && e.field===field);
      assert.ok(target,'Missing mutation for '+id+' '+field);
      label.rule = target.rule;
      if (field) assert.ok(text.startsWith(field) || text.startsWith("'"+field+"'") || text.startsWith('"'+field+'"'),
        'Wrong property at '+position(label));
      else if (kind==='sdk') assert.ok(text.startsWith(id),'Wrong SDK call at '+position(label));
      else if (kind==='dynamic') assert.ok(text.startsWith('fetch('));
      else if (kind==='helper') assert.ok(text.startsWith('request('));
      else if (kind==='http-wrapper') assert.match(text,/^(?:(?:(?:this|github)\.)?request\(|gh\.(?:paginate|get)<|f\()/);
      else assert.match(text,/^(?:this\.|octo|client\.|github(?:Client)?\.|tools\.github\.|api(?:\.|\s*$)|context\.(?:octokit|github)\.)/);
      wanted.set(key(label),label);
    }
  }
  result.controls = controls.size;
  for (const m of predictions) {
    const target = challenge.expected.get(m.fingerprint);
    assert.ok(target && target.operation===m.operation);
    const {file,line,column} = m;
    const actual = {file,line,column,kind:m.via,id:target.id,field:m.property.length?m.property.join('.'):undefined,rule:target.rule};
    const label = wanted.get(key(actual));
    const relevant = target.field===actual.field && (target.field ? m.category==='field-read' : m.category==='operation-call');
    if (relevant && label) {
      wanted.delete(key(actual));
      result.hits.push(label);
    } else {
      result.extra.push(actual);
      if (controls.delete(position(actual))) result.falseControls++;
    }
  }
  result.misses = [...wanted.values()];
  return result;
}

export function summarize(scores: Score[]) {
  const hits = scores.flatMap(s=>s.hits), misses = scores.flatMap(s=>s.misses);
  const extras = scores.flatMap(s=>s.extra);
  const tp = hits.length, fp = extras.length, fn = misses.length;
  const grouped = (group:(s:Site)=>string) => {
    const rows = new Map<string,{found:number;total:number}>();
    for (const s of [...hits,...misses]) {
      const key = group(s), row = rows.get(key) ?? {found:0,total:0};
      row.total++;
      if (hits.includes(s)) row.found++;
      rows.set(key,row);
    }
    return Object.fromEntries([...rows.entries()].sort(([a],[b])=>a.localeCompare(b,'en')));
  };
  return {
    tp,fp,fn,precision:tp+fp ? tp/(tp+fp) : null, recall:tp+fn ? tp/(tp+fn) : null,
    controls:scores.reduce((total,s)=>total+s.controls,0),
    falseControls:scores.reduce((total,s)=>total+s.falseControls,0),
    byKind:grouped(s=>s.kind),byRule:grouped(s=>s.rule),
    byScope:grouped(s=>named.has(s.kind)?'originalPatterns':'otherPatterns')
  };
}
