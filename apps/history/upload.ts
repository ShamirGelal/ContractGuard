import { execFile } from 'node:child_process';
import { readFile, stat, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { inputRecord, Results } from '../../packages/engine/report.ts';
import { config } from '../../packages/github/snapshot.ts';
import { digest, type Target } from '../../packages/github/check.ts';
import { positive,repository,validSha } from '../../packages/github/api.ts';
import { readReports, type Artifact } from '../web/reports.ts';
import { payload,type RecordEntry } from './record.ts';

type Job = {target:Target; run:Artifact['run']; status:string};
const maxArtifact = 128 * 1024 * 1024;
const source = (body:string) => ({size:Buffer.byteLength(body),text:async()=>body,lastModified:0});

export async function records(job:Job,body?:string,advice?:string,now=Date.now()):Promise<RecordEntry[]> {
  const {target,run,status} = job;
  const {policy} = target;
  if (!body && status!=='failure') throw Error('Expected the deterministic report');
  // An active scan job may fail before it uploads an artifact. Preserve that
  // failure explicitly, without claiming that any operations were checked.
  const data:Artifact = body ? JSON.parse(body) : {
    version:1,baselinePolicy:'base-tip',target,run,recordedAt:now,
    entries:policy.entries.map(path=>{
      const result = new Results();
      result.diagnostic('workflow','',path,'The scan job failed before a report was archived. See the Actions run.','error');
      return {path,report:result.report({old:inputRecord(undefined,path),new:inputRecord(undefined,path)})};
    })
  };
  if (data.version!==1 || 'reportVersion' in data || digest(data.target)!==digest(target) ||
      data.run?.id!==run.id || data.run.attempt!==run.attempt ||
      typeof data.recordedAt!=='number' || !Number.isSafeInteger(data.recordedAt) || data.recordedAt>now+300000 ||
      digest(data.entries.map(e=>e.path))!==digest(policy.entries)) throw Error('Unexpected scan provenance');
  const inputs = [source(body ?? JSON.stringify(data))];
  if (advice) {
    try {
      if (JSON.parse(advice)?.version===2) inputs.push(source(advice));
    } catch { console.warn('Ignored unreadable guidance'); }
  }
  const {entries,skipped} = await readReports(inputs,maxArtifact);
  if (entries.length!==policy.entries.length) throw Error('Invalid dashboard report');
  if (skipped) console.warn('Some optional guidance was rejected');
  return entries.map((entry,index)=>({...entry,run,repositoryId:String(target.repositoryId),
    revision:{pull:target.pull,base:target.base,head:target.head},
    id:[entry.time,run.id,run.attempt,target.pull,index].join('-')}));
}

const execute = promisify(execFile);
async function upload(bucket:string,dir:string,key:string,bytes:Buffer) {
  const path = join(dir,randomUUID()+'.json');
  await writeFile(path,bytes,{flag:'wx',mode:0o600});
  try {
    for (let attempt=0; ; attempt++) {
      try {
        await execute('aws',['s3api','put-object','--bucket',bucket,'--key',key,'--if-none-match','*',
          '--content-type','application/json','--body',path,'--no-cli-pager'],
          {timeout:60000,env:{...process.env,AWS_RETRY_MODE:'standard',AWS_MAX_ATTEMPTS:'4'}});
        return;
      } catch (error) {
        const message = (error as {stderr?:string}).stderr ?? '';
        if (message.includes('(PreconditionFailed)')) return; // Already delivered.
        if (attempt>=2) throw Error('Could not store scan');
        await new Promise(resolve=>setTimeout(resolve,1000*2**attempt));
      }
    }
  } finally { await unlink(path); }
}

async function main(env:NodeJS.ProcessEnv) {
  const dir = env.RUNNER_TEMP!;
  const bucket = env.HISTORY_BUCKET ?? '';
  const target:Target = JSON.parse(Buffer.from(env.EXPECTED_TARGET!,'base64url').toString());
  const policy = config(JSON.parse(await readFile('.github/contractguard.json','utf8')));
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) || target.repository!==repository(env.GITHUB_REPOSITORY!) ||
      !positive(target.repositoryId) || String(target.repositoryId)!==env.GITHUB_REPOSITORY_ID ||
      !positive(target.pull) || String(target.pull)!==env.PR_NUMBER || target.base!==env.TRUSTED_SHA ||
      target.workflow!==target.base || !validSha(target.base) || !validSha(target.head) ||
      digest(policy)!==digest(target.policy)) throw Error('Mismatched workflow configuration');
  async function load(folder:string,name:string) {
    const path = join(dir,folder,name);
    if ((await stat(path)).size>maxArtifact) throw Error('Artifact too large');
    return readFile(path,'utf8');
  }
  const body = env.HAS_REPORT==='true' ? await load('evidence','contractguard-report.json') : undefined;
  const advice = env.HAS_ADVICE==='true' ? await load('advice','contractguard-explanations.json').catch(()=>undefined) : undefined;
  const run = {id:env.GITHUB_RUN_ID!,attempt:env.SCAN_ATTEMPT || env.GITHUB_RUN_ATTEMPT!};
  const entries = await records({target,run,status:env.SCAN_STATUS!},body,advice);
  for (const entry of entries) {
    const {key,bytes} = payload(entry,{repository:target.repository,repositoryId:env.GITHUB_REPOSITORY_ID});
    await upload(bucket,dir,key,bytes);
  }
  console.log('Stored PR contract reports:',entries.length);
}
if (import.meta.main) main(process.env).catch(()=>{
  console.error('History delivery failed. Check the prepared target, artifact, role and bucket. The GitHub check is independent.');
  process.exitCode=1;
});
