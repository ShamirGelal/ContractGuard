import { compareFiles } from '../../packages/engine/compare.ts';
import { analyzeConsumers } from '../../packages/dependency-analysis/index.ts';
import type { Match } from '../../packages/dependency-analysis/report.ts';

// These labels are authored against the pinned files, independently of AST
// traversal. Each distinct read is a positive, even on a shared source line.
const cases = [
  {
    pair:'fixtures/sample/course', registration:'apps/sample-api/consumers.json',
    operation:'GET /courses/{courseId}', field:'credits',
    positives:['consumer.ts:11:11 projectedCredits guard-conflict fetch'],
    negatives:[] as string[]
  },
  {
    pair:'fixtures/impact/invoices',registration:'fixtures/impact/consumers.json',
    operation:'GET /invoices/{id}', field:'total',
    positives:[
      'portal/http.ts:4:22 display guard-conflict fetch',
      'portal/http.ts:11:11 format field-read fetch',
      'portal/view.tsx:5:24 Summary field-read generated-model',
      'portal/view.tsx:11:11 render field-read generated-client',
      'portal/view.tsx:13:19 render field-read generated-client',
      'portal/view.tsx:13:31 render field-read generated-client',
      'portal/view.tsx:13:57 render field-read generated-client'
    ],
    // Local object, different host, method, SDK operation, shadowed import and structural type.
    negatives:['8:20','8:37','8:49','8:66','12:18','15:15'].map(p => 'portal/unrelated.ts:'+p)
  }
];
const position = (m: Match) => [m.file,m.line,m.column].join(':');

export async function evaluateImpact() {
  let tp=0, negatives=0;
  const missed: string[] = [], unexpected: string[] = [], falseMatches: string[] = [];
  const unresolved: string[] = [];
  for (const test of cases) {
    const ext = test.pair.endsWith('course') ? '.openapi.json' : '.yaml';
    const report = await compareFiles(test.pair+'-v1'+ext,test.pair+'-v2'+ext);
    const [finding] = report.findings;
    if (report.exitCode !== 1 || report.findings.length !== 1 || finding.operation !== test.operation ||
        finding.ruleId !== 'CG014') throw new Error('Unexpected comparison for '+test.pair);
    const scan = await analyzeConsumers(test.registration,report.findings);
    const [consumer] = scan.consumers;
    if (!consumer || consumer.error) throw new Error('Consumer unavailable for '+test.pair);
    const expected = new Set(test.positives);
    for (const m of consumer.matches) {
      const key = [position(m),m.function,m.category,m.via].join(' ');
      if (m.fingerprint === finding.fingerprint && m.operation === test.operation &&
          m.property.length === 1 && m.property[0] === test.field && expected.delete(key)) tp++;
      else unexpected.push(key);
      if (test.negatives.includes(position(m))) falseMatches.push(position(m));
    }
    negatives += test.negatives.length;
    missed.push(...expected);
    for (const gap of consumer.unresolved) unresolved.push(gap.reason);
  }
  const fp = unexpected.length, fn = missed.length;
  return {
    tp,fp,fn,precision:tp/(tp+fp || 1),recall:tp/(tp+fn || 1),
    negatives,falseMatches,missed,unexpected,unresolvedCount:unresolved.length,unresolved
  };
}

if (import.meta.main) {
  const score = await evaluateImpact();
  console.log(JSON.stringify(score,null,2));
  if (score.fp || score.fn) process.exitCode = 1;
}
