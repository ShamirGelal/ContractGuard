import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareFiles } from '../../packages/engine/compare.ts';
import type { Json } from '../../packages/contracts/input.ts';
import { benchmark, distribution } from './benchmark.ts';
import { mutate, type Edit } from './mutations.ts';
import { observe, regressions, summarize, type Label, type Row } from './scoring.ts';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here,'../..');
const fixture = (path: string) => join(here,path);
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const read = (path: string) => readFile(path,'utf8');
const canonical = async (path: string) => (await read(path)).replaceAll('\r\n','\n');
type Domain = {id:string; split:'calibration'|'heldout'; file:string};
type Case = {id:string; api:string; baselineEdits?:Edit[]; edits:Edit[]; expect:Label};
type PublicFile = {file:string; sha256:string; removal:{path:string;method:string}};

async function main() {
  const args = process.argv.slice(2);
  const check = args[0] === '--check';
  if (check) args.shift();
  if (args.length && (args.length !== 2 || args[0] !== '--output' || !args[1])) {
    throw new Error('Usage: npm run evaluate -- [--check] [--output results.json]');
  }
  const lockText = await canonical(fixture('lock.json'));
  const lock = JSON.parse(lockText);
  const labels = await canonical(fixture('cases.jsonl')), catalog = await canonical(fixture('corpus.json'));
  if (sha(labels) !== lock.labelsSha256 || sha(catalog) !== lock.catalogSha256) throw new Error('Corpus catalog or labels do not match the lock');
  const cases: Case[] = labels.trimEnd().split('\n').map(x=>JSON.parse(x));
  const domains: Domain[] = JSON.parse(catalog);
  const originals = new Map<string,Json>();
  for (const d of domains) {
    const bytes = await canonical(fixture(d.file));
    if (sha(bytes) !== lock.contracts[d.id] || originals.has(d.id)) throw new Error('Invalid baseline '+d.id);
    originals.set(d.id,JSON.parse(bytes));
  }
  if (new Set(cases.map(x=>x.id)).size !== cases.length) throw new Error('Duplicate case ID');
  const pkg = join(root,'node_modules','@readme','oas-examples'), raw = join(pkg,'3.0','json');
  const upstream = JSON.parse(await read(join(pkg,'package.json')));
  if (upstream.name !== lock.publicPackage || upstream.version !== lock.publicVersion || upstream.gitHead !== lock.publicCommit) {
    throw new Error('Public package differs from corpus lock');
  }
  const sources: PublicFile[] = lock.publicFiles;
  const available = (await readdir(raw)).filter(x=>x.endsWith('.json')).sort();
  if (JSON.stringify(sources.map(x=>x.file)) !== JSON.stringify(available)) throw new Error('Public source list differs from lock');
  for (const source of sources) {
    if (sha(await readFile(join(raw,source.file))) !== source.sha256) throw new Error('Public snapshot differs: '+source.file);
  }

  const dir = await mkdtemp(join(tmpdir(),'contractguard-evaluation-'));
  try {
    const hashFiles = async (names:string[]) => Object.fromEntries(await Promise.all(names.sort().map(async f=>[f,sha(await canonical(join(root,f)))])));
    const production: string[] = [];
    for (const folder of ['packages/contracts','packages/engine','apps/cli']) {
      for (const f of await readdir(join(root,folder))) if (f.endsWith('.ts') && !f.endsWith('.test.ts')) production.push(folder+'/'+f);
    }
    const codeHashes = await hashFiles(production);
    const tools = await hashFiles(['tests/evaluation/run.ts','tests/evaluation/mutations.ts','tests/evaluation/scoring.ts','tests/evaluation/benchmark.ts']);
    let engineVersion = '', rulesetVersion = '';
    async function measure(id:string, expected: Label, a:string, b:string) {
      const start = performance.now(), report = await compareFiles(a,b);
      engineVersion = report.engineVersion; rulesetVersion = report.rulesetVersion;
      return {id, expected, actual:observe(report), elapsedMs:Math.round((performance.now()-start)*10)/10,
        firstDiagnostic:report.diagnostics[0]?.message.replaceAll(dir,'<work>') ?? null};
    }

    const a = join(dir,'baseline.json'), b = join(dir,'proposed.json');
    const rows: (Row & {api:string;split:string})[] = [];
    for (const c of cases) {
      const domain = domains.find(d=>d.id===c.api);
      if (!domain) throw new Error('Unknown case baseline: '+c.id);
      try {
        const old = mutate(originals.get(c.api)!,c.baselineEdits ?? []);
        const next = mutate(old,c.edits);
        await Promise.all([writeFile(a,JSON.stringify(old)),writeFile(b,JSON.stringify(next))]);
        rows.push({...await measure(c.id,c.expect,a,b),api:c.api,split:domain.split});
      } catch (error) { throw new Error('Case '+c.id+' failed to run',{cause:error}); }
    }
    const authored = {
      calibration:summarize(rows.filter(r=>r.split==='calibration')), heldout:summarize(rows.filter(r=>r.split==='heldout')),
      combined:summarize(rows), latencies:distribution(rows.map(r=>r.elapsedMs))
    };
    console.log('Controlled corpus:', rows.length,'cases;',authored.heldout.exactMatches,'of',authored.heldout.cases,'holdout cases matched exactly.');

    const mutated = join(dir,'public');
    await cp(raw,mutated,{recursive:true});
    const publicRows = [];
    for (const source of sources) {
      const file = join(raw,source.file), target = join(mutated,source.file);
      const original = await readFile(file);
      const {path,method} = source.removal;
      const input = JSON.parse(original.toString('utf8'));
      const route = input.paths[path];
      if (!route || !Object.hasOwn(route,method)) throw new Error('Public mutation location drifted: '+source.file);
      const identity = await measure(source.file+'/unchanged',{analysis:'complete',breaking:[]},file,file);
      delete route[method]; // Keep the path, including any sibling methods. The labeled rule is method removal.
      await writeFile(target,JSON.stringify(input));
      const removal = await measure(source.file+'/remove-method',{analysis:'complete',breaking:[['CG002',method.toUpperCase()+' '+path,'/method']]},file,target);
      await writeFile(target,original); // Other specifications might refer to this file.
      publicRows.push(identity,removal);
    }
    const identities = publicRows.filter(x=>x.id.endsWith('/unchanged'));
    const removals = publicRows.filter(x=>x.id.endsWith('/remove-method'));
    const publicCoverage = { unchanged:summarize(identities), removed:summarize(removals),
      completedRemovalFindings:summarize(removals.filter(x=>x.actual.analysis==='complete')).breaking };
    console.log('Public corpus:',identities.filter(x=>x.actual.analysis==='complete').length,'of',sources.length,'unchanged documents fully analyzed.');

    const bench = await benchmark(dir,join(root,'apps/cli/contractguard.ts'),join(root,'fixtures/sample/course-v1.openapi.json'),
      join(root,'fixtures/sample/course-v2.openapi.json'));
    const results = {format:1,measuredAt:new Date().toISOString(),engineVersion,rulesetVersion,
      corpusSha256:sha(lockText),dependencyLockSha256:sha(await canonical(join(root,'package-lock.json'))),
      codeHashes,evaluatorHashes:tools,
      environment:{node:process.version,os:platform(),release:release(),arch:process.arch,cpu:cpus()[0]?.model,
        availableLogicalCpus:availableParallelism(),visibleMemoryGiB:Math.round(totalmem()/2**30*100)/100},
      authored,publicCoverage,bench,cases:rows,publicCases:publicRows};
    console.log('Holdout breaking findings:',JSON.stringify(authored.heldout.breaking));
    for (const g of bench.groups) console.log(g.size,g.mode,'p95',g.p95Ms,'ms;',g.correct,'of',g.n,'correct.');
    if (check) {
      const prior = JSON.parse(await read(fixture('results.json')));
      if (prior.corpusSha256 !== results.corpusSha256) throw new Error('Published results use a different corpus lock');
      const failures = regressions([...prior.cases, ...prior.publicCases], [...rows, ...publicRows]);
      if (failures.length) throw new Error('Corpus regressions: ' + failures.join(', '));
      if (bench.groups.some(g => g.correct !== g.n || g.warmup?.correct === false) || bench.determinism.some(pair => !pair.identical)) {
        throw new Error('A benchmark comparison failed or produced a different report');
      }
      console.log('Corpus regression check passed for', rows.length + publicRows.length, 'comparisons.');
    }
    if (args[1]) {
      const target = resolve(args[1]), temp = target+'.'+process.pid+'.tmp';
      try { await writeFile(temp,JSON.stringify(results,null,2)+'\n',{flag:'wx'}); await rename(temp,target); }
      finally { await rm(temp,{force:true}); }
      console.log('Results:',target);
    }
  } finally { await rm(dir,{recursive:true,force:true}); }
}
await main();
