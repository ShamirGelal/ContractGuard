import {execFileSync} from 'node:child_process';

// Operator command after a reviewed apply. Do not enable delivery until both
// the app and anonymous denial are reachable and the GitHub identity matches.
function output(name:string) {
  return execFileSync('terraform',['-chdir=infra/history','output','-raw',name],{encoding:'utf8'}).trim();
}
const repo = output('repository');
const repoId = output('repository_id');
const region = output('region');
const bucket = output('bucket');
const role = output('history_role');
const url = new URL(output('dashboard'));
const github = (...args:string[])=>execFileSync('gh',args,{encoding:'utf8'}).trim();
if (github('api','repos/'+repo,'--jq','.id')!==repoId) throw Error('GitHub repository identity mismatch');
if (url.protocol!=='https:' || !url.hostname.endsWith('.execute-api.'+region+'.amazonaws.com')) {
  throw Error('Unexpected API origin');
}
const probe = (path:string)=>fetch(new URL(path,url),{redirect:'error',signal:AbortSignal.timeout(15000)});
const health = await probe('health');
if (!health.ok || (await health.json()).status!=='ok' || (await probe('api/scans')).status!==401) {
  throw Error('Dashboard health or anonymous access check failed');
}
console.log('Verified',repo,url.origin);
if (process.argv[2]==='--enable') {
  for (const [key,value] of [['REGION',region],['BUCKET',bucket],['HISTORY_ROLE',role]]) {
    github('variable','set','CONTRACTGUARD_'+key,'--repo',repo,'--body',value);
  }
  console.log('Enabled ContractGuard history for future PR scans.');
} else {
  console.log('No settings changed. Use --enable to configure the three GitHub repository variables.');
}
