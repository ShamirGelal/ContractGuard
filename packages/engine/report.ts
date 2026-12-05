import { createHash } from 'node:crypto';
import type { Json } from '../contracts/input.ts';
import type { Snapshot } from '../contracts/index.ts';

export type Finding = {
  ruleId: string; operation: string; location: string; before: Json; after: Json; reason: string;
  classification: 'breaking' | 'review'; severity: 'error' | 'warning'; fingerprint: string;
  schemaSources?: { old: string | null; new: string | null };
};
export type Diagnostic = { code: string; operation: string; location: string; message: string };
type State = 'complete' | 'partial' | 'invalid' | 'error';
const policy = { version: '1', blockBreaking: true, blockIncomplete: true, blockReview: false };
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function inputRecord(snapshot: Snapshot | undefined, entry: string) {
  if (!snapshot) return { entry, sha256: null, files: [] };
  return { entry: snapshot.entry, sha256: hash([snapshot.entry, snapshot.files]), files: snapshot.files };
}

export function pointer(base: string, ...parts: string[]) {
  return base + parts.map(p => '/' + p.replaceAll('~', '~0').replaceAll('/', '~1')).join('');
}

export class ComparisonLimit extends Error {}
export class Results {
  private findings = new Map<string, Finding>();
  private diagnostics = new Map<string, Diagnostic>();
  private state: State = 'complete';
  private work = 0;
  private evidenceSize = 0;
  coverage = { oldOperations: 0, newOperations: 0, matchedOperations: 0, schemaPairs: 0 };

  charge(amount = 1) {
    this.work += amount;
    if (this.work > 100_000 || this.findings.size + this.diagnostics.size >= 2_000) {
      throw new ComparisonLimit('Comparison work or report limit reached');
    }
  }

  finding(ruleId: string, operation: string, location: string, before: Json, after: Json,
          reason: string, classification: Finding['classification'] = 'breaking', schemaSources?: Finding['schemaSources']) {
    const fingerprint = hash([ruleId, operation, location, before, after]);
    if (this.findings.has(fingerprint)) return;
    const finding: Finding = { ruleId, operation, location, before, after, reason, classification,
      severity: classification === 'breaking' ? 'error' : 'warning', fingerprint, ...(schemaSources ? {schemaSources} : {}) };
    this.evidenceSize += Buffer.byteLength(JSON.stringify(finding));
    if (this.evidenceSize > 8 * 1024 * 1024) throw new ComparisonLimit('Finding evidence size limit reached');
    this.findings.set(fingerprint, finding);
  }

  diagnostic(code: string, operation: string, location: string, message: string, state: State = 'partial') {
    const priority: State[] = ['complete','partial','invalid','error'];
    if (priority.indexOf(state) > priority.indexOf(this.state)) this.state = state;
    const d = { code, operation, location, message };
    this.diagnostics.set(JSON.stringify(d), d);
  }

  report(inputs: { old: ReturnType<typeof inputRecord>; new: ReturnType<typeof inputRecord> }) {
    const findings = [...this.findings.values()].sort((a,b) => order(a.operation,b.operation) ||
      order(a.location,b.location) || order(a.ruleId,b.ruleId) || order(a.fingerprint,b.fingerprint));
    const diagnostics = [...this.diagnostics.entries()].sort(([a],[b]) => order(a,b)).map(([,d]) => d);
    const breaking = findings.some(f => f.classification === 'breaking');
    const complete = this.state === 'complete';
    return {
      reportVersion: '1', engineVersion: '0.1.0', rulesetVersion: '1', policyHash: hash(policy), inputs,
      analysis: this.state, compatibility: breaking ? 'breaking' : complete ? 'compatible' : 'unknown',
      decision: !complete ? 'incomplete' : breaking ? 'fail' : 'pass', coverage: this.coverage,
      findings, diagnostics, exitCode: !complete ? 2 : breaking ? 1 : 0
    };
  }
}

export type Report = ReturnType<Results['report']>;
