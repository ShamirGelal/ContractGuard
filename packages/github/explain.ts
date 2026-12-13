import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configuredProvider, explain } from '../explanations/index.ts';
import { literal, renderFinding } from '../explanations/render.ts';
import { encode, type Run } from './presentation.ts';
import type { Scan } from './scan.ts';

// Read the local file produced by the trusted scan step, never a PR-supplied artifact.
// This process gets neither the GitHub token nor a channel into the publication packet.
export async function explainScan() {
  const env = process.env;
  const dir = env.RUNNER_TEMP!;
  const scan: Scan & {run: Run} = JSON.parse(await readFile(join(dir, 'contractguard-report.json'), 'utf8'));
  const {target, run} = scan;
  if (encode(target) !== env.EXPECTED_TARGET || target.repositoryId !== Number(env.GITHUB_REPOSITORY_ID) ||
      target.headRepositoryId !== target.repositoryId || target.pull !== Number(env.PR_NUMBER) ||
      target.workflow !== env.TRUSTED_SHA || run.id !== env.GITHUB_RUN_ID || run.attempt !== env.GITHUB_RUN_ATTEMPT) {
    throw new Error('Untrusted explanation target');
  }
  const rows = scan.entries.flatMap(({path, report}) => report.findings.map(finding => ({path, finding})));
  const batch = await explain(rows.map(row => row.finding), configuredProvider());
  const records = batch.records.map((record, i) => ({path: rows[i].path, ...record}));
  await writeFile(join(dir, 'contractguard-explanations.json'),
    JSON.stringify({target, run, ...batch, records}) + '\n', {flag:'wx'});
  const summary = [
    '## ContractGuard suggestions for PR #' + target.pull,
    '',
    'Review suggestions against the original report. The compatibility check is independent.',
    '',
    literal(target.head) + ' · ' + batch.model + ' · prompt ' + batch.promptVersion + ' · requests ' + batch.requests
  ];
  for (const [i, record] of records.slice(0, 10).entries()) {
    if (i === 0 || record.path !== records[i-1].path) summary.push('', 'Contract ' + literal(record.path));
    summary.push('', renderFinding(rows[i].finding, record, 'markdown'));
  }
  summary.push('', 'The guidance artifact lists all ' + records.length + ' findings by fingerprint.');
  await appendFile(env.GITHUB_STEP_SUMMARY!, summary.join('\n') + '\n');
}

if (import.meta.main) {
  try { await explainScan(); }
  catch {
    console.error('ContractGuard explanation unavailable. See the compatibility report.');
    process.exitCode = 1;
  }
}
