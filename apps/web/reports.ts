import type { Report } from '../../packages/engine/report.ts';
import type { Impact, Site } from '../../packages/dependency-analysis/report.ts';
import type { Explanations } from '../../packages/explanations/index.ts';
import type { Scan } from '../../packages/github/scan.ts';
import type { Run } from '../../packages/github/presentation.ts';

export type Result = Report & { impact?: Impact; explanations?: Explanations };
export type Entry = {
  id: string; repository: string; path: string; time: number; report: Result;
  revision?: Pick<Scan['target'], 'base'|'head'|'pull'>;
  run?: Run;
};
export type Summary = Omit<Entry,'report'> & Pick<Result,'analysis'|'compatibility'|'decision'> &
  { breaking: number; review: number };
export type Catalog = { demo: boolean; skipped: number; scans: Summary[]; live?:boolean; cursor?:string };
export const maxBytes = 32 * 1024 * 1024;
export const maxFiles = 100;

export function summarize({report, ...metadata}: Entry): Summary {
  const {analysis, compatibility, decision, findings} = report;
  const breaking = findings.filter(f => f.classification === 'breaking').length;
  return {...metadata, analysis, compatibility, decision, breaking, review:findings.length-breaking};
}

const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0;
const string = (s: unknown) => typeof s === 'string';
const optional = (s: unknown) => s === undefined || string(s);
const site = (s: Site) => string(s.file) && string(s.function) && count(s.line) && count(s.column);
const sha = (s: string) => string(s) && /^[a-f0-9]{40}$/i.test(s);
const repositoryName = /^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/i;

export function sourceUrl(repository: string, commit: string, path: string, line?: number) {
  const parts = path.split('/');
  if (!repositoryName.test(repository) || !sha(commit) || /[\\\p{Cc}]/u.test(path) ||
      parts.some(s => !s || s === '.' || s === '..' || !s.isWellFormed())) return;
  return 'https://github.com/' + repository + '/blob/' + commit + '/' +
    parts.map(encodeURIComponent).join('/') + (line ? '#L' + line : '');
}

// Check the fields consumed by the UI. Preserve the engine's own verdict verbatim.
export function checkReport(r: Result) {
  const {coverage:c, impact:i, explanations:e} = r;
  if (r.reportVersion !== '1' || ![r.engineVersion,r.rulesetVersion,r.policyHash].every(string) ||
      !['complete','partial','invalid','error'].includes(r.analysis) ||
      !['pass','fail','incomplete'].includes(r.decision) ||
      !['breaking','compatible','unknown'].includes(r.compatibility) ||
      ![c.matchedOperations,c.oldOperations,c.newOperations,c.schemaPairs].every(count) ||
      ![r.inputs.old,r.inputs.new].every(s => string(s.entry) && (s.sha256 === null || string(s.sha256))) ||
      !Array.isArray(r.findings) || !Array.isArray(r.diagnostics) ||
      r.findings.length + r.diagnostics.length > 2000 ||
      !r.diagnostics.every(d => [d.operation,d.location,d.code,d.message].every(string)) ||
      !r.findings.every(f => [f.fingerprint,f.operation,f.location,f.reason,f.ruleId,f.severity].every(string) &&
        ['breaking','review'].includes(f.classification) && 'before' in f && 'after' in f &&
        (!f.schemaSources || [f.schemaSources.old,f.schemaSources.new].every(s => s === null || string(s))))) {
    throw Error('Unsupported report');
  }
  if (i !== undefined && (i.version !== 1 || !optional(i.error) ||
      !['analyzed','partial','unavailable','not-applicable'].includes(i.status) ||
      !Array.isArray(i.consumers) || !i.consumers.every(a =>
        string(a.repository) && optional(a.revision) && optional(a.error) && count(a.files) &&
        Array.isArray(a.unresolved) && a.unresolved.every(g => string(g.reason) && (!g.at || site(g.at))) &&
        Array.isArray(a.matches) && a.matches.every(m => site(m) && site(m.source) &&
          [m.fingerprint,m.snippet,m.via,m.category].every(string) &&
          (!m.conflict || (site(m.conflict.at) && string(m.conflict.test) && string(m.conflict.rejects) &&
            (!m.conflict.arithmetic || site(m.conflict.arithmetic)))) &&
          (!m.alternativeSources || (Array.isArray(m.alternativeSources) && m.alternativeSources.every(site))) &&
          (!m.trace || (Array.isArray(m.trace) && m.trace.every(t => site(t) && string(t.action)))))))) {
    throw Error('Unsupported consumer evidence');
  }
  const fingerprints = new Set(r.findings.map(f=>f.fingerprint));
  if (i?.consumers.some(c => c.matches.some(m => !fingerprints.has(m.fingerprint)))) {
    throw Error('Unmatched consumer evidence');
  }
  if (e !== undefined && (e.version !== 2 || ![e.model,e.provider,e.promptVersion].every(string) ||
      !Array.isArray(e.records) || !e.records.every(x =>
        fingerprints.delete(x.fingerprint) &&
        [x.fingerprint,x.explanation,x.possibleImpact,x.limitations].every(string) &&
        optional(x.consumerAction) && Array.isArray(x.remediations) && x.remediations.every(string) &&
        (x.status === 'available' || (x.status === 'unavailable' && string(x.reason)))))) {
    throw Error('Unsupported guidance');
  }
}

export type Artifact = Scan & {run:Run;recordedAt?:number};
type Guidance = Omit<Explanations,'records'> & Pick<Artifact,'target'|'run'> &
  {records:(Explanations['records'][number] & {path:string})[]};

function identity({target,run}: Pick<Artifact,'target'|'run'>) {
  if (!string(run?.id) || !string(run?.attempt) || !/^\d+$/.test(run.id) || !/^\d+$/.test(run.attempt)) return;
  const {repository,repositoryId,headRepositoryId,pull,base,head,workflow,policy} = target;
  return JSON.stringify([repository,repositoryId,headRepositoryId,pull,base,head,workflow,policy.root,policy.entries,run.id,run.attempt]);
}

function decode(data: Result | Artifact, id: string, time: number): Entry[] {
  if ('reportVersion' in data) {
    checkReport(data);
    return [{id, time, repository:'Local CLI', path:data.inputs.new.entry, report:data}];
  }
  const {target,entries,version} = data;
  if (version !== 1 || !string(target.repository) || !repositoryName.test(target.repository) ||
      !sha(target.base) || !sha(target.head) || !count(target.pull) || target.pull < 1 ||
      !string(target.policy.root) || !Array.isArray(target.policy.entries) ||
      !Array.isArray(entries) || !entries.length || entries.length > 8) throw Error('Unsupported scan');
  const {repository,base,head,pull,policy} = target;
  const metadata = identity(data) ? {run:{id:data.run.id,attempt:data.run.attempt}} : {};
  if (data.recordedAt !== undefined) {
    if (!Number.isSafeInteger(data.recordedAt) || !Number.isFinite(new Date(data.recordedAt).getTime())) throw Error('Invalid timestamp');
    time = data.recordedAt;
  }
  return entries.map(({path,report},n) => {
    if (!string(path) || !policy.entries.includes(path)) throw Error('Missing contract path');
    checkReport(report);
    return {id:id+'-'+n, time, repository, path:policy.root==='.' ? path : policy.root+'/'+path,
      revision:{base,head,pull}, ...metadata, report};
  });
}

type Source = {size:number;lastModified:number;text:()=>Promise<string>};

// Both browser-selected files and the directory adapter use this same importer.
export async function readReports(files: Source[], byteLimit = maxBytes) {
  const entries: Entry[] = [];
  const scans = new Map<string,Artifact>();
  const sidecars: Guidance[] = [];
  let skipped = Math.max(0,files.length-maxFiles);
  let remaining = byteLimit;
  for (const [index,file] of files.slice(0,maxFiles).entries()) {
    try {
      if (file.size > remaining) { skipped++; continue; }
      remaining -= file.size;
      const data = JSON.parse(await file.text());
      // Ensure nested evidence can be serialized by the API and UI.
      JSON.stringify(data);
      if (data?.version === 2 && Array.isArray(data.records)) {
        sidecars.push(data);
        continue;
      }
      const rows = decode(data,String(index),file.lastModified);
      if (data.version === 1 && data.target && data.run) {
        const key = identity(data);
        if (key) scans.set(key,data);
      }
      entries.push(...rows);
    } catch { skipped++; }
  }
  for (const sidecar of sidecars) {
    try {
      const key = identity(sidecar);
      const scan = key && scans.get(key);
      if (!scan) { skipped++; continue; }
      const {version,model,provider,promptVersion,requests,records} = sidecar;
      if (records.some(x=>!scan.entries.some(e=>e.path===x.path))) throw Error('Unknown contract');
      const batches = scan.entries.map(({path,report}) => {
        const explanations = {version,model,provider,promptVersion,requests,records:records.filter(r=>r.path===path)};
        checkReport({...report,explanations});
        return explanations;
      });
      // Only attach after every path and fingerprint has been checked.
      scan.entries.forEach(({report},i) => Object.assign(report,{explanations:batches[i]}));
      scans.delete(key);
    } catch { skipped++; }
  }
  return {entries,skipped};
}

export function catalog(entries: Entry[], skipped = 0, demo = false): Catalog {
  return {demo, skipped, scans:entries.map(summarize).sort((a,b) => b.time-a.time)};
}

export function day(time: number) {
  const date = new Date(time);
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}

export function filter(scans: Summary[], repository: string, since: string, until: string,
                       search = '', state = '', kind = '') {
  const term = search.trim().toLowerCase();
  return scans.filter(s => (!repository || s.repository === repository) && day(s.time) >= since &&
    (!until || day(s.time) <= until) && (!state || s.analysis === state) &&
    (!kind || (kind === 'review' ? s.review : s.breaking)) &&
    [s.repository,s.path,s.revision?.head,s.revision && '#' + s.revision.pull].some(v => v?.toLowerCase().includes(term)));
}
