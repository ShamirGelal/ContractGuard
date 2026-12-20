import type { Finding } from '../engine/report.ts';
import type { Explanation } from './index.ts';
import { display, localGuidance } from './local.ts';

// The code span must stay inside a single Markdown table cell even if a PR
// supplies a backtick, pipe, newline, HTML tag or a workflow command.
export function literal(text: string) {
  const safe = display(text).replaceAll('\\','\\u005c').replaceAll('`', '\\u0060').replaceAll('|','\\u007c');
  return '`' + (display(safe) || '""') + '`';
}

function prose(text: string) {
  return display(text, 480).replace(/[^\p{L}\p{N} .,+"'-]/gu, c => '&#' + c.codePointAt(0) + ';');
}

// Shared layout for the terminal, a local Markdown preview and the Actions summary.
export function renderFinding(f: Finding, record: Explanation | undefined, format: 'text' | 'markdown', limitations?: string) {
  const detail = record ?? localGuidance(f);
  const md = format === 'markdown';
  const value = md ? literal : (s: string) => s;
  const breaking = f.classification === 'breaking';
  const title = breaking ? 'Breaking change' : 'Review needed';
  const lines = [
    (md ? '### ' + (breaking ? '🔴 ' : '🟡 ') : '') + title + ' · ' + value(f.ruleId),
    '',
    (md ? '**Endpoint** ' : 'Endpoint  ') + value(detail.operation),
    (md ? '\n**Location** ' : 'Location  ') + value(detail.area) + (detail.field ? ' · ' + value(detail.field) : '')
  ];
  if (md) {
    lines.push('', '| Previous | New |', '| --- | --- |',
      '| ' + value(detail.previous) + ' | ' + value(detail.current) + ' |');
  } else {
    lines.push('  ' + detail.previous + ' → ' + detail.current);
  }
  const ai = record?.status === 'available' ? ' (AI suggestion, unverified)' : '';
  const section = (heading: string, body: string) => {
    if (md) lines.push('', '**' + heading + '**', '', prose(body));
    else lines.push('', heading, '  ' + body);
  };
  section('What changed', detail.explanation);
  section('Why it matters' + ai, detail.possibleImpact);
  if (detail.example) section('Illustrative example', detail.example);
  const [primary, alternative] = detail.remediations;
  if (primary) section(breaking ? 'Recommended fix' : 'Review step', primary);
  if (alternative) section('Alternative', alternative);
  if (detail.consumerAction) {
    section((breaking ? 'Consumer migration' : 'Client check') + ai, detail.consumerAction +
      (breaking ? ' This only helps updated clients.' : ''));
  }
  section('Limitations', limitations ?? detail.limitations);
  if (record?.status === 'unavailable') {
    lines.push('', 'AI explanation unavailable (' + record.reason + '). Showing offline advice.');
  }
  return lines.join('\n');
}
