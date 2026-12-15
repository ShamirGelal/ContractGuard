import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeConsumers } from '../../../packages/dependency-analysis/index.ts';
import { challenges, type Challenge } from './contracts.ts';
import { registrationFor } from './registrations.ts';
import { pinImports } from '../../../packages/dependency-analysis/pins.ts';
import { github, immich, materialize, prepare, snapshots, linkedPins, holdoutPins, validationPins, replicationPins } from './snapshots.ts';
import { checkedLabels, score, summarize, meetsTarget } from './score.ts';
import truth from './labels.json' with {type:'json'};
import followup from './followup.json' with {type:'json'};
import fresh from './holdout.json' with {type:'json'};
import validation from './validation.json' with {type:'json'};
import replication from './replication.json' with {type:'json'};
import replicationBaseline from './replication-results.json' with {type:'json'};
import baseline from './phase73.json' with {type:'json'};

async function run() {
  const flags = process.argv.slice(2);
  const editions = ['--initial','--linked','--holdout','--validation','--replication','--replication-sdk','--sparse'];
  if (!flags.every(f=>['--fetch','--json','--check','--target',...editions].includes(f)) ||
      editions.filter(f=>flags.includes(f)).length > 1) {
    throw new Error('Expected --fetch, --json, --check, --target and at most one of '+editions.join(', ')+'.');
  }
  const edition = editions.find(f=>flags.includes(f))?.slice(2) ?? 'reviewed';
  const initial = edition==='initial', linked = edition==='linked';
  // The replication uses the existing validation contracts and shared
  // registrations verbatim. Only the consumer sources and labels differ.
  const extraSDK = edition==='replication-sdk';
  const replicate = edition==='replication' || extraSDK;
  const cohort = new Map([
    ['holdout',{pins:holdoutPins,labels:fresh}],
    ['validation',{pins:validationPins,labels:validation}],
    ['replication',{pins:replicationPins,labels:replication}]
  ]).get(extraSDK ? 'replication' : edition);
  const scenario = replicate ? 'validation' : edition;
  const labels: unknown = structuredClone(cohort?.labels ?? truth);
  checkedLabels(labels);
  if (!initial && !cohort) {
    // Preserve the pre-run labels. Two additional typed parameter reads were
    // confirmed after inspecting the initial unmatched predictions.
    labels[immich]['web/src/lib/queries/album.query.ts'].push(
      [97,52,'model','getAlbumInfo','id'], [98,44,'model','getAlbumInfo','id']);
    checkedLabels(followup);
    Object.assign(labels,followup);
  }
  const pins = cohort ? [...snapshots.filter(p=>p.repository===github),...cohort.pins] : linked ? linkedPins : snapshots;
  await prepare(flags.includes('--fetch'),pins);
  const root = await mkdtemp(join(tmpdir(),'contractguard-oss-'));
  try {
    const consumers = pins.filter(pin=>pin.repository!==github && !(initial && Object.hasOwn(followup,pin.repository)));
    assert.deepEqual(consumers.map(s=>s.repository).sort(),Object.keys(labels).sort());
    const cases = new Map<string,Challenge>([[github,await challenges(root,github,scenario)]]);
    if (!cohort) cases.set(immich,await challenges(root,immich,scenario));
    const rows = [];
    const gaps: Record<string,number> = {};
    for (const [index,pin] of consumers.entries()) {
      const {repository,revision} = pin;
      const external = Object.hasOwn(followup,repository);
      const provider = repository===immich || external ? immich : github;
      const challenge = cases.get(provider)!;
      const dir = join(root,'consumer-'+index);
      await mkdir(dir);
      const {files,lines} = await materialize(dir,pin);
      if (linked) {
        // Simulate registration preparation in an isolated directory with
        // only the reviewed upstream files. No new pins enter the worker.
        const seeds = snapshots.find(p=>p.repository===repository)!;
        const expanded = pinImports(dir,Object.keys(seeds.files).filter(f=>f.endsWith('.ts')));
        assert.deepEqual(expanded,files,'Import closure differs from the approved pins for '+repository);
      }
      const path = join(dir,'consumer.json');
      const {bindings,sdks} = registrationFor(provider,repository,scenario,challenge.bindings);
      // Separate post-run experiment. registrationFor creates a fresh
      // source list per project, leaving the original profile unchanged.
      if (extraSDK) {
        assert.ok(sdks);
        sdks.github.sources.push(
          {module:'@octokit/action',export:'Octokit',kind:'constructor'},
          {module:'probot',export:'Context',kind:'type',member:'octokit'}
        );
      }
      await writeFile(path,JSON.stringify({version:1,consumers:[{repository,files,bindings,sdks}]}),{flag:'wx'});
      const result = await analyzeConsumers(path,challenge.findings);
      const [c] = result.consumers;
      assert.ok(c && !c.error && c.files === lines.size,repository+': '+(result.error ?? c?.error));
      const sites = {...labels[repository]};
      // Dependency files add no expected sites. Any extra prediction still counts.
      if (linked || replicate) for (const file of lines.keys()) sites[file] ??= [];
      const scored = score(sites,lines,c.matches,challenge);
      for (const g of c.unresolved) gaps[g.reason] = (gaps[g.reason] ?? 0)+1;
      rows.push({repository,revision,files:c.files,status:result.status,unresolved:c.unresolved,
        snapshot:c.revision,...scored});
    }
    const summary = summarize(rows);
    const operations = [...cases.values()].reduce((count,c)=>count+c.bindings.length,0);
    const mutations = [...cases.values()].reduce((count,c)=>count+c.findings.length,0);
    const files = rows.reduce((count,row)=>count+row.files,0);
    const stats = {edition,consumers:rows.length,files,operations,mutations,...summary,gaps,meetsTarget:meetsTarget(summary)};
    if (flags.includes('--target') && !stats.meetsTarget) {
      console.error('Quality target missed. Expected recall >= 90%, precision >= 95% and zero flagged controls.');
      process.exitCode = 1;
    }
    if (flags.includes('--check')) {
      const perProject = Object.fromEntries(rows.map(r=>[r.repository,
        [r.hits.length,r.misses.length,r.extra.length,r.controls,r.unresolved.length]]));
      const expected = ((replicate ? replicationBaseline : baseline) as Record<string,unknown>)[edition];
      assert.deepEqual({...stats,perProject},expected);
    }
    if (flags.includes('--json')) {
      console.log(JSON.stringify({version:1,stats,rows},null,2));
      return;
    }
    if (edition === 'reviewed' || initial) {
      console.log('Using reviewed import mappings. Run --sparse to measure the original 40 files without these mappings.');
    }
    console.table(rows.map(r=>({repository:r.repository,files:r.files,matched:r.hits.length,missed:r.misses.length,
      extra:r.extra.length,controls:r.controls,gaps:r.unresolved.length})));
    console.log(JSON.stringify(stats,null,2));
    console.log('Use --json for individual sites. Use --target to require 90% recall, 95% precision and zero flagged controls.');
  } finally { await rm(root,{recursive:true,force:true}); }
}

try { await run(); }
catch (error) {
  console.error(error instanceof Error ? error.message : 'Evaluation failed');
  process.exitCode = 1;
}
