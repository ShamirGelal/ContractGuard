import { digest, type Target, type Publication } from './check.ts';
import type { Scan } from './scan.ts';

export type Run = { id: string; attempt: string };
export const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url');
const short = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, ' ').slice(0, 260);
const count = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max;

// Only a bounded subset crosses into the job with checks:write. The raw artifact stays archived.
export function preview(scan: Scan, run: Run) {
  const rows = scan.entries.map(({path, report}) => {
    const lines = report.diagnostics.slice(0, 2).map(d => short(d.code + ' ' + d.message));
    for (const f of report.findings.slice(0, 3)) {
      lines.push(short(f.ruleId + ' ' + f.operation + ' ' + f.location + ' ' +
        JSON.stringify(f.before) + ' → ' + JSON.stringify(f.after)));
    }
    return {path, analysis:report.analysis, decision:report.decision,
      breaking:report.findings.filter(f => f.classification === 'breaking').length,
      warnings:report.findings.filter(f => f.classification === 'review').length,
      diagnostics:report.diagnostics.length, old:report.coverage.oldOperations,
      matched:report.coverage.matchedOperations, lines};
  });
  return {version:1, key:digest(scan.target), run:run.id, attempt:run.attempt, rows};
}

type Row = ReturnType<typeof preview>['rows'][number];

function validate(row: Row, path: string) {
  if (!row || row.path !== path || !['complete','partial','invalid','error'].includes(row.analysis) ||
      ![row.breaking,row.warnings,row.diagnostics].every(n => count(n, 2000)) ||
      !count(row.old, 50_000) || !count(row.matched, row.old) ||
      (row.analysis === 'complete') !== (row.diagnostics === 0) ||
      !Array.isArray(row.lines) || row.lines.length !== Math.min(2,row.diagnostics) + Math.min(3,row.breaking + row.warnings) ||
      !row.lines.every(line => typeof line === 'string' && line === short(line))) {
    throw new Error('Invalid publication row');
  }
  const expected = row.analysis !== 'complete' ? 'incomplete' : row.breaking ? 'fail' : 'pass';
  if (row.decision !== expected || (expected === 'pass' && row.matched !== row.old)) {
    throw new Error('Inconsistent check decision');
  }
}

export function publication(target: Target, run: Run, data: string): Publication {
  if (!data || data.length > 100_000 || !/^[a-zA-Z0-9_-]+$/.test(data)) throw new Error('Invalid publication envelope');
  const packet = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  if (packet.version !== 1 || packet.key !== digest(target) || packet.run !== run.id || packet.attempt !== run.attempt ||
      !Array.isArray(packet.rows) || packet.rows.length !== target.policy.entries.length) throw new Error('Publication identity differs');
  let breaking = 0, warnings = 0, incomplete = 0;
  const lines = ['Base tip ' + target.base, 'PR head  ' + target.head];
  for (const [i, row] of packet.rows.entries()) {
    validate(row, target.policy.entries[i]);
    if (row.decision === 'incomplete') incomplete++;
    breaking += row.breaking;
    warnings += row.warnings;
    lines.push('', row.path + ' | ' + row.analysis + ' | ' + row.matched + '/' + row.old +
      ' baseline operations matched', ...row.lines);
  }
  const title = breaking + ' breaking, ' + warnings + ' warnings, ' + incomplete + ' incomplete contracts';
  // Indent every line as literal Markdown, including PR-controlled operation names and schema values.
  const summary = lines.map(s => '    ' + s).join('\n') +
    '\n\nThe report artifact contains all findings. Coverage is limited to the supported OpenAPI model.';
  return {conclusion:breaking || incomplete ? 'failure' : 'success', title, summary};
}
