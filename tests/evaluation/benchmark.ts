import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareFiles } from '../../packages/engine/compare.ts';
import type { Report } from '../../packages/engine/report.ts';

const sha = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');

export function distribution(sample: number[]) {
  if (!sample.length) return { n: 0, p50Ms: null, p95Ms: null, maxMs: null };
  const sorted = [...sample].sort((a,b) => a-b);
  return { n: sample.length, p50Ms: sorted[Math.ceil(sorted.length * .5)-1],
    p95Ms: sorted[Math.ceil(sorted.length * .95)-1], maxMs: sorted.at(-1)! };
}

function largeContract() {
  const paths: Record<string, unknown> = {};
  const contract = { openapi:'3.0.3', info:{title:'Telemetry archive',version:'1',description:''}, paths };
  const limit = 1024 * 1024;
  let bytes = Buffer.byteLength(JSON.stringify(contract));
  for (let n = 0; ; n++) {
    const properties = Object.fromEntries(Array.from({length:12}, (_,i) => ['channel'+i,{
      type:'integer', description:('Historical reading for channel ' + i + ' in station group ' + n + '. ').repeat(6)
    }]));
    const key = '/series/' + n;
    const operation = { get:{ responses:{'200':{description:'Latest readings',content:{'application/json':{
      schema:{type:'object',properties,required:['channel0']}
    }}}}}};
    const delta = Buffer.byteLength(JSON.stringify({[key]:operation})) - 2 + (n ? 1 : 0);
    if (bytes + delta >= limit - 100) break;
    paths[key] = operation;
    bytes += delta;
  }
  contract.info.description = 'x'.repeat(limit - bytes);
  const old = JSON.stringify(contract);
  const next = old.replace('"channel0":{"type":"integer"', '"channel0":{"type":"string"');
  if (Buffer.byteLength(old) !== limit || next === old) throw new Error('Invalid boundary fixture');
  return { old, next, operations:Object.keys(paths).length };
}

export async function benchmark(dir: string, cli: string, smallOld: string, smallNew: string) {
  const big = largeContract();
  const archiveOld = join(dir, 'archive-old.json');
  const archiveNew = join(dir, 'archive-new.json');
  await Promise.all([writeFile(archiveOld, big.old), writeFile(archiveNew, big.next)]);
  const pairs = [
    { size: 'small', old: smallOld, next: smallNew, operation: 'GET /courses/{courseId}', property: 'credits' },
    { size: 'boundary', old: archiveOld, next: archiveNew, operation: 'GET /series/0', property: 'channel0' }
  ];
  const groups = [];
  const determinism = [];
  for (const pair of pairs) {
    const hashes = new Set<string | null>();
    let repeats = 0;
    for (const mode of ['fresh-cli','warm-parent']) {
      async function trial() {
        const start = performance.now();
        let code: number | null = null;
        let report: Report | undefined;
        let error: string | undefined;
        try {
          if (mode === 'fresh-cli') {
            const proc = spawnSync(process.execPath, [cli, pair.old, pair.next, '--format', 'json'], {
              encoding: 'utf8', windowsHide: true, timeout: 30_000
            });
            code = proc.status;
            error = proc.error?.message || proc.stderr?.trim() || undefined;
            if (proc.stdout) report = JSON.parse(proc.stdout);
          } else {
            report = await compareFiles(pair.old, pair.next);
            code = report.exitCode;
          }
        } catch (cause) {
          error = String(cause);
        }
        const ms = Math.round((performance.now() - start) * 10) / 10;
        const analysis = report?.analysis ?? 'error';
        const finding = report?.findings[0];
        const correct = code === 1 && analysis === 'complete' && report?.decision === 'fail' &&
          report.findings.length === 1 && finding?.classification === 'breaking' && finding.ruleId === 'CG014' &&
          finding.operation === pair.operation && finding.location === '/responses/200/content/application~1json/schema/properties/' + pair.property;
        error ??= report?.diagnostics[0]?.message;
        return { ms, code, analysis, correct, reportSha256: report ? sha(JSON.stringify(report)) : null, ...(error ? { error } : {}) };
      }
      const warmup = mode === 'warm-parent' ? await trial() : null;
      const trials = [];
      for (let i=0;i<10;i++) trials.push(await trial());
      for (const trial of trials) hashes.add(trial.reportSha256);
      repeats += trials.length;
      groups.push({ size: pair.size, mode, warmup, trials, correct: trials.filter(x => x.correct).length,
        ...distribution(trials.map(x => x.ms)) });
    }
    determinism.push({ size: pair.size, repeats, identical: hashes.size === 1 && !hashes.has(null), reportHashes: [...hashes] });
  }
  const [old, next] = await Promise.all([readFile(smallOld), readFile(smallNew)]);
  return {
    small: { oldBytes: old.length, newBytes: next.length, oldSha256: sha(old), newSha256: sha(next) },
    boundary: { oldBytes: Buffer.byteLength(big.old), newBytes: Buffer.byteLength(big.next),
      operations: big.operations, oldSha256: sha(big.old), newSha256: sha(big.next) },
    groups, determinism
  };
}
