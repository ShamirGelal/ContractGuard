import { digest, type Target, type Publication } from './check.ts';
import type { Scan } from './scan.ts';
import { display, localGuidance } from '../explanations/local.ts';
import { literal } from '../explanations/render.ts';

export type Run = { id: string; attempt: string };
export const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url');
const short = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, ' ').slice(0, 260);
const count = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max;

// Only a bounded subset crosses into the job with checks:write. The raw artifact stays archived.
export function preview(scan: Scan, run: Run) {
  const rows = scan.entries.map(({path, report}) => {
    const lines = report.diagnostics.slice(0, 2).map(d => short(d.code + ' ' + d.message));
    const changes = report.findings.slice(0, 3).map(f => {
      const d = localGuidance(f);
      return {
        rule:f.ruleId, classification:f.classification,
        operation:display(d.operation,120), subject:display(d.field ? d.area + ' · ' + d.field : d.area,120),
        previous:display(d.previous,100), current:display(d.current,100),
        action:display(d.remediations[0] ?? d.explanation,160)
      };
    });
    return {path, analysis:report.analysis, decision:report.decision,
      breaking:report.findings.filter(f => f.classification === 'breaking').length,
      warnings:report.findings.filter(f => f.classification === 'review').length,
      diagnostics:report.diagnostics.length, old:report.coverage.oldOperations,
      matched:report.coverage.matchedOperations, lines, changes};
  });
  return {version:2, key:digest(scan.target), run:run.id, attempt:run.attempt, rows};
}

type Row = ReturnType<typeof preview>['rows'][number];

function validate(row: Row, path: string) {
  if (!row || row.path !== path || !['complete','partial','invalid','error'].includes(row.analysis) ||
      ![row.breaking,row.warnings,row.diagnostics].every(n => count(n, 2000)) ||
      !count(row.old, 50_000) || !count(row.matched, row.old) ||
      (row.analysis === 'complete') !== (row.diagnostics === 0) ||
      !Array.isArray(row.changes) || row.changes.length !== Math.min(3,row.breaking + row.warnings) ||
      !Array.isArray(row.lines) || row.lines.length !== Math.min(2,row.diagnostics) ||
      !row.lines.every(line => typeof line === 'string' && line === short(line))) {
    throw new Error('Invalid publication row');
  }
  let breaks = 0;
  for (const c of row.changes) {
    if (!c || typeof c.rule !== 'string' || !/^(?:CG|SDK)\d{3}$/.test(c.rule) ||
        !['breaking','review'].includes(c.classification) ||
        ![c.operation,c.subject,c.previous,c.current,c.action].every(s => typeof s === 'string' && s === display(s,160))) {
      throw new Error('Invalid finding preview');
    }
    if (c.classification === 'breaking') breaks++;
  }
  if (breaks > row.breaking || row.changes.length - breaks > row.warnings) throw new Error('Invalid preview counts');
  const expected = row.analysis !== 'complete' ? 'incomplete' : row.breaking ? 'fail' : 'pass';
  if (row.decision !== expected || (expected === 'pass' && row.matched !== row.old)) {
    throw new Error('Inconsistent check decision');
  }
}

export function publication(target: Target, run: Run, data: string): Publication {
  if (!data || data.length > 100_000 || !/^[a-zA-Z0-9_-]+$/.test(data)) throw new Error('Invalid publication envelope');
  const packet = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  if (packet.version !== 2 || packet.key !== digest(target) || packet.run !== run.id || packet.attempt !== run.attempt ||
      !Array.isArray(packet.rows) || packet.rows.length !== target.policy.entries.length) throw new Error('Publication identity differs');
  let breaking = 0, warnings = 0, incomplete = 0;
  const lines = ['Base ' + literal(target.base) + ' · PR head ' + literal(target.head)];
  for (const [i, row] of packet.rows.entries()) {
    validate(row, target.policy.entries[i]);
    if (row.decision === 'incomplete') incomplete++;
    breaking += row.breaking;
    warnings += row.warnings;
    lines.push('', '### ' + literal(row.path), '', row.analysis + ' · ' + row.matched + '/' + row.old +
      ' baseline operations matched');
    for (const diagnostic of row.lines) lines.push('', literal(diagnostic));
    if (row.changes.length) {
      lines.push('', '| Finding | Endpoint | Affected area | Previous | New | Suggested action |',
        '| --- | --- | --- | --- | --- | --- |');
      for (const c of row.changes) {
        const cells = [c.rule + ' ' + c.classification, c.operation, c.subject, c.previous, c.current, c.action];
        lines.push('| ' + cells.map(literal).join(' | ') + ' |');
      }
    }
  }
  const title = breaking + ' breaking, ' + warnings + ' warnings, ' + incomplete + ' incomplete contracts';
  const summary = lines.join('\n') +
    '\n\nSee the workflow run for all findings and optional explanations. Coverage is limited to the supported OpenAPI model.';
  return {conclusion:breaking || incomplete ? 'failure' : 'success', title, summary};
}
