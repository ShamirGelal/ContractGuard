import { checkReport, maxBytes, summarize, type Entry } from '../web/reports.ts';

export type Scope = {repository:string; repositoryId:string};
export type RecordEntry = Entry & {repositoryId:string; run:{id:string;attempt:string}; revision:NonNullable<Entry['revision']>};

// One key per contract in a PR run. Replaying an event cannot create a second row.
// Distinct reruns, base updates and matrix jobs (same run, different PR) remain visible.
export const validId = (id:string) => /^\d{13}(?:-[1-9]\d{0,19}){3}-[0-7]$/.test(id);
export function objectKey(scope:Scope,id:string) {
  if (!validId(id) || !/^[1-9]\d*$/.test(scope.repositoryId)) throw Error('Invalid scan identity');
  return 'scans/'+scope.repositoryId+'/'+id+'.json';
}

export function validate(entry:RecordEntry,scope:Scope,key:string) {
  const {repository,repositoryId,id,time,revision,run,path,report} = entry;
  const [stamp,runId,attempt,pr] = id.split('-');
  if (repository!==scope.repository || repositoryId!==scope.repositoryId || objectKey(scope,id)!==key ||
      Number(stamp)!==time || !Number.isSafeInteger(time) || run.id!==runId || run.attempt!==attempt ||
      !Number.isSafeInteger(revision.pull) || String(revision.pull)!==pr ||
      ![revision.base,revision.head].every(s=>typeof s==='string' && /^[a-f0-9]{40}$/.test(s)) ||
      typeof path!=='string' || !path || path.length>500) throw Error('History record mismatch');
  checkReport(report);
  // Only project known fields into DynamoDB. Evidence stays in S3.
  return summarize({repository,id,time,path,report,run:{id:runId,attempt},
    revision:{pull:revision.pull,base:revision.base,head:revision.head}});
}

export function payload(entry:RecordEntry,scope:Scope) {
  const key = objectKey(scope,entry.id);
  validate(entry,scope,key);
  const bytes = Buffer.from(JSON.stringify(entry));
  if (bytes.length>maxBytes) throw Error('Contract report exceeds the storage limit');
  return {key,bytes};
}
