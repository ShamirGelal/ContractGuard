import { isDeepStrictEqual } from 'node:util';
import type { Report } from '../../packages/engine/report.ts';

export type Key = [rule: string, operation: string, location: string];
export type Label = { analysis: Report['analysis']; breaking: Key[]; review?: Key[]; diagnostics?: string[] };
export type Counts = { tp: number; fp: number; fn: number };
export type Observation = {
  analysis: string; compatibility: string; decision: string; exitCode: number;
  breaking: Key[]; review: Key[]; diagnostics: string[];
};

export function observe(report: Report): Observation {
  const keys = (classification: string): Key[] => report.findings
    .filter(f => f.classification === classification).map(f => [f.ruleId, f.operation, f.location]);
  return { analysis: report.analysis, compatibility: report.compatibility, decision: report.decision,
    exitCode: report.exitCode, breaking: keys('breaking'), review: keys('review'),
    diagnostics: [...new Set(report.diagnostics.map(d => d.code))].sort() };
}

// Compare sets inside each case. Two locations for the same rule are two distinct findings.
export function match(expected: Key[], actual: Key[]) {
  const encode = (keys: Key[]) => new Map(keys.map(k => [JSON.stringify(k), k]));
  const truth = encode(expected), predictions = encode(actual);
  if (truth.size !== expected.length) throw new Error('Duplicate finding in a case label');
  return {
    tp: [...truth].filter(([key]) => predictions.has(key)).map(([,k]) => k),
    fn: [...truth].filter(([key]) => !predictions.has(key)).map(([,k]) => k),
    fp: [...predictions].filter(([key]) => !truth.has(key)).map(([,k]) => k),
    duplicates: actual.length - predictions.size
  };
}

export function score(expected: Label, actual: Observation) {
  const breaking = match(expected.breaking, actual.breaking);
  const review = match(expected.review ?? [], actual.review);
  const complete = expected.analysis === 'complete';
  const exitCode = complete ? (expected.breaking.length ? 1 : 0) : 2;
  const compatibility = expected.breaking.length ? 'breaking' : complete ? 'compatible' : 'unknown';
  const verdict = actual.analysis === expected.analysis && actual.exitCode === exitCode &&
    actual.compatibility === compatibility && actual.decision === ['pass','fail','incomplete'][exitCode];
  const diagnostics = JSON.stringify([...(expected.diagnostics ?? [])].sort()) === JSON.stringify(actual.diagnostics);
  const exact = verdict && diagnostics && !breaking.fp.length && !breaking.fn.length && !breaking.duplicates &&
    !review.fp.length && !review.fn.length && !review.duplicates;
  return { breaking, review, verdict, diagnostics, exact };
}

export function metrics({ tp, fp, fn }: Counts) {
  return { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : null, recall: tp + fn ? tp / (tp + fn) : null };
}

export type Row = { id: string; expected: Label; actual: Observation; elapsedMs: number };

// A known miss may be fixed. Any new miss, missing case, or change in the behavior
// of an unresolved case needs review before the published baseline is replaced.
export function regressions(previous: Row[], current: Row[]): string[] {
  const remaining = new Map(previous.map(row => [row.id, row]));
  const failures: string[] = [];
  for (const row of current) {
    const before = remaining.get(row.id);
    remaining.delete(row.id);
    if (!before || !isDeepStrictEqual(before.expected, row.expected)) {
      failures.push(row.id);
    } else if (!score(row.expected, row.actual).exact && !isDeepStrictEqual(before.actual, row.actual)) {
      failures.push(row.id);
    }
  }
  return failures.concat([...remaining.keys()]);
}

export function summarize(rows: Row[]) {
  const perRule = new Map<string, Counts>();
  const total = {tp: 0, fp: 0, fn: 0}, review = {tp: 0, fp: 0, fn: 0};
  const failures: string[] = [];
  let supported = 0, abstained = 0, duplicates = 0, verdictMatches = 0;
  for (const row of rows) {
    const result = score(row.expected, row.actual);
    if (!result.exact) failures.push(row.id);
    if (result.verdict) verdictMatches++;
    if (row.actual.analysis !== 'complete') abstained++;
    duplicates += result.breaking.duplicates + result.review.duplicates;
    // Eligibility is set by the published oracle. Unexpected abstentions stay in the denominator.
    if (row.expected.analysis !== 'complete') continue;
    supported++;
    for (const kind of ['tp','fp','fn'] as const) {
      review[kind] += result.review[kind].length;
      total[kind] += result.breaking[kind].length;
      for (const [rule] of result.breaking[kind]) {
        const count = perRule.get(rule) ?? {tp:0, fp:0, fn:0};
        count[kind]++;
        perRule.set(rule, count);
      }
    }
  }
  return { cases: rows.length, supported, abstained, incompleteRate: rows.length ? abstained / rows.length : null,
    verdictMatches, exactMatches: rows.length - failures.length, failures, duplicates, breaking: metrics(total),
    review: metrics(review), perRule: Object.fromEntries([...perRule.keys()].sort().map(k => [k, metrics(perRule.get(k)!)])) };
}
