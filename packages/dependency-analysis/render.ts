import { display } from '../explanations/local.ts';
import type { Finding } from '../engine/report.ts';
import type { Gap, Impact, Match, Site } from './report.ts';

const reasons: Record<Gap['reason'],string> = {
  'unmapped-operation':'No matching registered operation or response status',
  'unsupported-location':'Unsupported response schema location',
  'dynamic-url':'Cannot resolve the request URL or base',
  'dynamic-method':'Cannot resolve the HTTP method',
  'ambiguous-binding':'More than one mapping matches',
  'missing-import':'Import outside the registered snapshot or mappings',
  'unresolved-symbol':'Cannot resolve the value to a declaration',
  'dynamic-key':'Computed field name',
  'any':'Explicit any limits tracing',
  'unsupported-flow':'Cannot trace this value through the surrounding code',
  'mutable':'Mutable value or property write',
  'syntax':'Source has syntax errors',
  'trace-limit':'Trace depth exceeded',
  'unsupported-import':'Dynamic import'
};

function location(s: Site) { return s.file + ':' + s.line + ':' + s.column; }

const actions = {
  then:'Promise callback', decode:'Decode JSON', unwrap:'Unwrap data', tuple:'Select result',
  alias:'Bind value', read:'Read field', argument:'Pass argument', parameter:'Receive argument', return:'Return value'
} as const;

function consequence(m: Match) {
  if (m.conditional) return m.category === 'field-read'
    ? 'This field can come from the changed operation. Verify which response reaches this read at runtime.'
    : 'This call can reach the changed operation. Check the runtime configuration and request path.';
  if (m.conflict) {
    const action = m.conflict.arithmetic ? ' before performing arithmetic' : '';
    const at = m.conflict.at;
    const subject = at.function===m.function && at.file===m.file ? 'This function' : display(at.function)+'()';
    return subject+' rejects ' + m.conflict.rejects + ' values' + action + '. It throws an error for the new type.';
  }
  return m.category === 'field-read' ? 'Reads the affected field. Check how the caller handles the change.'
    : 'Calls the changed operation. Check whether this caller relies on the old behavior.';
}

export function renderImpact(impact: Impact, findings: Finding[], md: boolean) {
  // These spans are outside tables. Preserve operators such as || in guards.
  const code = (text: string) => {
    const safe = display(text);
    return md ? '`' + safe.replaceAll('`','\\u0060') + '`' : safe;
  };
  const lines = [(md ? '## ' : '') + 'Downstream impact (' + impact.status + ')'];
  if (impact.status === 'not-applicable') return lines[0] + '\n\nNo findings to trace.';
  if (impact.error) lines.push('',impact.error);
  for (const consumer of impact.consumers) {
    lines.push('',(md ? '### ' : '') + code(consumer.repository) +
      (consumer.revision ? ' · ' + code(consumer.revision.slice(0,19)) : ''));
    if (consumer.error) lines.push('',consumer.error);
    if (!consumer.matches.length && !consumer.error) lines.push('','No resolved uses in the supported patterns.');
    for (const m of consumer.matches) {
      const f = findings.find(f => f.fingerprint === m.fingerprint)!;
      const fn = m.function.startsWith('<') ? m.function : m.function + '()';
      const label = m.conflict ? 'Conflicting check' : m.category === 'field-read' ? 'Field reference' : 'Call site';
      const field = m.property.length ? ' · ' + m.property.map(key => code(key || '""')).join(' / ') : '';
      lines.push('',(md ? '**' + label + '**' : label) + ' · ' + code(f.ruleId) + ' · ' + code(m.operation) + field,
        '',code(location(m)) + ' → ' + code(fn) + ' · ' + code(m.snippet),'',consequence(m),
        '', 'Source ' + code(location(m.source)) + ' (' + m.via + ')');
      if (m.trace?.length) {
        lines.push('', 'Data flow', '');
        for (const step of m.trace) {
          const owner = step.function.startsWith('<') ? '' : ' in '+code(step.function+'()');
          lines.push('- '+actions[step.action]+owner+' at '+code(location(step)));
        }
      }
      for (const source of m.alternativeSources ?? []) lines.push('Other possible source ' + code(location(source)));
      if (m.conflict) {
        lines.push('', 'Guard ' + code(location(m.conflict.at)) + ' · ' + code(m.conflict.test));
        if (m.conflict.arithmetic) lines.push('','Arithmetic ' + code(location(m.conflict.arithmetic)));
      }
    }
    if (consumer.unresolved.length) {
      lines.push('', 'Unresolved areas (' + consumer.unresolved.length + ')','');
      for (const g of consumer.unresolved) {
        const f = g.fingerprint && findings.find(x => x.fingerprint === g.fingerprint);
        const where = g.at ? location(g.at) : f ? f.ruleId + ' ' + f.operation : '';
        lines.push('- ' + reasons[g.reason] + (where ? ' · ' + code(where) : ''));
      }
    }
  }
  lines.push('','Static evidence covers registered code only. Other callers and runtime behavior remain unknown.');
  return lines.join('\n');
}
