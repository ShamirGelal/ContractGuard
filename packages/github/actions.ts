import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GitHub, positive, validSha } from './api.ts';
import { beginCheck, currentTarget, digest, finishCheck, type Publication, type Target } from './check.ts';
import { config } from './snapshot.ts';
import { encode, preview, publication } from './presentation.ts';

function env(key: string) {
  const value = process.env[key];
  if (!value) throw new Error('Missing workflow input ' + key);
  return value;
}

async function output(name: string, data: string) {
  if (!/^[\w,\[\]-]+$/.test(data)) throw new Error('Unexpected workflow output encoding');
  await appendFile(env('GITHUB_OUTPUT'), name + '=' + data + '\n');
}

async function discover(api: GitHub, repoId: number) {
  const pulls: number[] = [];
  if (env('GITHUB_EVENT_NAME') === 'pull_request_target') {
    const event = JSON.parse(await readFile(env('GITHUB_EVENT_PATH'), 'utf8'));
    if (event.repository?.id !== repoId || !positive(event.number)) throw new Error('Invalid pull request event');
    pulls.push(event.number);
  } else if (env('GITHUB_EVENT_NAME') === 'push' && env('GITHUB_REF') === 'refs/heads/main') {
    for (let page = 1; ; page++) {
      const records = await api.get('/pulls?state=open&base=main&per_page=50&page=' + page);
      if (!Array.isArray(records) || !records.every(r => positive(r.number))) throw new Error('Invalid pull request list');
      pulls.push(...records.map(r => r.number));
      if (pulls.length > 256) throw new Error('Too many pull requests for a GitHub Actions matrix');
      if (records.length < 50) break;
    }
  } else throw new Error('Unexpected workflow event');
  await output('pulls', JSON.stringify([...new Set(pulls)]));
}

export async function runStage(mode: string) {
  const repo = env('GITHUB_REPOSITORY');
  const repoId = Number(env('GITHUB_REPOSITORY_ID'));
  const api = new GitHub(repo, env('GH_TOKEN'));
  const tool = env('TRUSTED_SHA');
  const run = {id:env('GITHUB_RUN_ID'), attempt:env('GITHUB_RUN_ATTEMPT')};
  if (!/^[1-9][0-9]*$/.test(run.id) || !/^[1-9][0-9]*$/.test(run.attempt) || !positive(repoId) || !validSha(tool)) {
    throw new Error('Invalid Actions identity');
  }
  if (mode === 'discover') return discover(api, repoId);

  const details = 'https://github.com/' + repo + '/actions/runs/' + run.id + '/attempts/' + run.attempt;
  const policy = config(JSON.parse(await readFile('.github/contractguard.json','utf8')));
  const number = Number(env('PR_NUMBER'));
  const latest = () => currentTarget(api, repo, repoId, number, tool, policy);
  if (mode === 'prepare') {
    const target = await latest();
    if (!target) {
      await output('active', 'false');
      return;
    }
    const id = await beginCheck(api, target, details);
    await output('sameRepository', String(target.headRepositoryId === repoId));
    await output('target', encode(target));
    await output('check', String(id));
    await output('active', 'true');
    return;
  }

  const encoded = env('EXPECTED_TARGET');
  if (encoded.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error('Bad prepared identity');
  const target: Target = JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
  if (target.repository !== repo || target.repositoryId !== repoId || target.pull !== number ||
      target.workflow !== tool || target.base !== tool || !validSha(target.head) || !positive(target.headRepositoryId) ||
      digest(target.policy) !== digest(policy)) throw new Error('Prepared target differs from workflow');

  if (mode === 'scan') {
    const {scan} = await import('./scan.ts');
    const report = await scan(api, target);
    await writeFile(join(env('RUNNER_TEMP'), 'contractguard-report.json'),
      JSON.stringify({...report,run,recordedAt:Date.now()}) + '\n', {flag:'wx'});
    const packet = preview(report, run);
    for (const row of packet.rows) {
      if (row.decision === 'pass' && !row.warnings) continue;
      // Use only trusted config, enum values and counts in workflow commands.
      const path = (policy.root === '.' ? '' : policy.root + '/') + row.path;
      console.log('::warning file=' + path + '::ContractGuard ' + row.analysis + ', ' +
        row.breaking + ' breaking findings and ' + row.warnings + ' review findings. See the report.');
    }
    await output('packet', encode(packet));
  } else if (mode === 'publish') {
    let result: Publication = {conclusion:'failure', title:'ContractGuard integration incomplete',
      summary:'The scan, report upload, or validation failed. Inspect the workflow run for details.'};
    let integrationFailure = true;
    if (env('SCAN_STATUS') === 'success') {
      try {
        result = publication(target, run, env('SCAN_PACKET'));
        integrationFailure = false;
      } catch { console.error('Rejected the scan summary.'); }
    }
    const conclusion = await finishCheck(api, Number(env('CHECK_ID')), target, latest, result, details);
    const summary = conclusion === 'cancelled' ? 'Superseded pull request scan.' : result.title + '\n\n' + result.summary;
    await appendFile(env('GITHUB_STEP_SUMMARY'), summary + '\n');
    if (integrationFailure && conclusion !== 'cancelled') throw new Error('Integration incomplete');
  } else throw new Error('Unknown workflow stage');
}

if (import.meta.main) {
  try { await runStage(process.argv[2]); }
  catch (error) {
    const message = error instanceof Error ? error.message.replace(/[\r\n]/g,' ').slice(0,400) : 'unknown error';
    console.error('ContractGuard integration failed:', message);
    process.exitCode = 1;
  }
}
