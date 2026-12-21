import { compareFiles } from '../../packages/engine/compare.ts';
import { analyzeConsumers } from '../../packages/dependency-analysis/index.ts';
import { limitsFor } from '../../packages/dependency-analysis/report.ts';
import { explain } from '../../packages/explanations/index.ts';
import type { Entry, Result } from './reports.ts';

// Only the timeline and repository labels are illustrative. Run the real checker
// once per distinct comparison, offline even if a Gemini key is configured.
export async function demoEntries(now = new Date()) {
  const course = 'fixtures/sample/course-v1.openapi.json';
  const billing = 'fixtures/impact/invoices-v1.yaml';
  const meter = 'fixtures/comparison/readings-v1.yaml';
  async function sample(repository: string, before: string, after: string, registry?: string) {
    const report: Result = await compareFiles(before,after);
    if (registry) report.impact = await analyzeConsumers(registry,report.findings);
    report.explanations = await explain(report.findings,undefined);
    if (report.impact) {
      for (const record of report.explanations.records) record.limitations = limitsFor(report.impact);
    }
    return {repository,path:report.inputs.new.entry,report};
  }
  const cases = [
    await sample('course-catalog',course,'fixtures/sample/course-v2.openapi.json','fixtures/impact/flow/consumers.json'),
    await sample('billing-api',billing,'fixtures/impact/invoices-v2.yaml','fixtures/impact/consumers.json'),
    await sample('meter-service',meter,'fixtures/comparison/readings-compatible.yaml'),
    await sample('meter-service',meter,'fixtures/dashboard/readings-review.yaml'),
    await sample('meter-service',meter,'fixtures/dashboard/readings-partial.yaml'),
    await sample('meter-service',meter,'fixtures/comparison/invalid.yaml'),
    await sample('course-catalog',course,course),
    await sample('billing-api',billing,billing)
  ];
  const entries: Entry[] = [];
  const timeline = [[0,7,4],[3,1,6],[2,3],[4,1,6,7],[0,2],[1,3,7],[2,5,6],[4,0,3],[3,6],[1,0,7],
    [3,7,2],[0,1,4,2],[1,6],[3,0,7],[1,2],[2,5],[0,3,6],[4,7],[3,1,7],[0,2],[2,6],[1,3],[7,0,4]];
  for (const [days,items] of timeline.entries()) {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    for (const [index,key] of items.entries()) {
      const time = date.getTime() - index * Math.min(3600000, Math.floor((date.getHours()*60+date.getMinutes())*15000));
      entries.push({...cases[key], id:'demo-'+entries.length, time});
    }
  }
  return entries;
}
