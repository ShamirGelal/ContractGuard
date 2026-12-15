#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { compareFiles } from '../../packages/engine/compare.ts';
import type { Report } from '../../packages/engine/report.ts';
import { configuredProvider, explain, type Explanations } from '../../packages/explanations/index.ts';
import { literal, renderFinding } from '../../packages/explanations/render.ts';
import { analyzeConsumers } from '../../packages/dependency-analysis/index.ts';
import { limitsFor, type Impact } from '../../packages/dependency-analysis/report.ts';
import { renderImpact } from '../../packages/dependency-analysis/render.ts';

const usage = 'Usage: contractguard <old-file> <new-file> [--format text|json|markdown] [--output file] [--old-root dir] [--new-root dir] [--consumers file] [--explain]\n' +
  '  --consumers  Trace findings in registered TypeScript snapshots offline. See apps/sample-api/consumers.json.\n' +
  '  --explain  Use GEMINI_API_KEY from the environment or ContractGuard root .env to send anonymized findings to Gemini. Otherwise show offline advice.';

function options(args: string[]) {
  const files: string[] = [];
  const flags = new Map<string,string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('-')) {
      files.push(arg);
      continue;
    }
    if (!['--format','--output','--old-root','--new-root','--explain','--consumers'].includes(arg) || flags.has(arg)) {
      throw new Error('Unknown or repeated option ' + arg);
    }
    if (arg === '--explain') { flags.set(arg, 'true'); continue; }
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error('Missing value for ' + arg);
    flags.set(arg,value);
  }
  if (files.length !== 2) throw new Error('Expected an old contract and a new contract.');
  const format = flags.get('--format') ?? 'text';
  if (!['text','json','markdown'].includes(format)) throw new Error('Expected --format text, json or markdown.');
  return { files, format, explain: flags.has('--explain'), output: flags.get('--output'), consumers:flags.get('--consumers'),
    roots: { old: flags.get('--old-root'), new: flags.get('--new-root') } };
}

function render(report: Report, markdown: boolean, explanations?: Explanations, impact?: Impact) {
  const lines = [(markdown ? '## ' : '') + 'ContractGuard ' + report.compatibility + ' (' + report.analysis + ', ' + report.decision + ')'];
  if (explanations) lines.push('', 'AI provider ' + explanations.model + ' (prompt ' +
    explanations.promptVersion + ', ' + explanations.requests + (explanations.requests === 1 ? ' request)' : ' requests)'));
  for (const [i, f] of report.findings.entries()) {
    if (explanations || markdown || impact) lines.push('',renderFinding(f, explanations?.records[i],
      markdown ? 'markdown' : 'text', impact && limitsFor(impact)));
    else lines.push('',f.ruleId + ' [' + f.classification + '] ' + f.operation + ' ' + f.location,
      '  ' + JSON.stringify(f.before) + ' -> ' + JSON.stringify(f.after), '  ' + f.reason);
  }
  for (const d of report.diagnostics) {
    const text = [d.code,d.operation,d.location].filter(Boolean).join(' ') + ': ' + d.message;
    lines.push('',markdown ? literal(text) : text);
  }
  if (impact) lines.push('',renderImpact(impact,report.findings,markdown));
  lines.push('',report.coverage.matchedOperations + ' of ' + report.coverage.oldOperations + ' baseline operations matched.');
  return lines.join('\n');
}

async function writeReport(file: string, body: string, report: Report, config: ReturnType<typeof options>) {
  const target = resolve(file);
  // Compare physical paths too, so an output alias cannot replace either input.
  let existing: string | undefined;
  try { existing = await realpath(target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (config.consumers) {
    const registry = resolve(config.consumers);
    if (!relative(registry,target) || (existing && !relative(await realpath(registry),existing))) {
      throw new Error('The output path is the consumer registration.');
    }
    if (existing && /\.tsx?$/i.test(existing)) {
      const { registrations } = await import('../../packages/dependency-analysis/registration.ts');
      const root = await realpath(dirname(registry));
      if (registrations(registry).some(r => Object.keys(r.files).some(p => !relative(resolve(root,p),existing!)))) {
        throw new Error('The output path is a registered consumer source.');
      }
    }
  }
  for (const [i,side] of (['old','new'] as const).entries()) {
    const source = config.files[i];
    if (!relative(resolve(source),target)) throw new Error('The output path is an input contract.');
    if (!existing) continue;
    const input = report.inputs[side];
    if (input.sha256 === null) throw new Error('Use a fresh output path when an input could not be loaded.');
    const root = config.roots[side] ?? dirname(resolve(source));
    for (const f of input.files) {
      if (!relative(await realpath(resolve(root,decodeURIComponent(f.path))),existing)) {
        throw new Error('The output path is an input contract.');
      }
    }
  }
  const temp = join(dirname(target),'.' + basename(target) + '.' + randomUUID() + '.tmp');
  const handle = await open(temp,'wx');
  try {
    try { await handle.writeFile(body); } finally { await handle.close(); }
    await rename(temp,target);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

async function main(args: string[]) {
  if (args.length === 1 && ['--help','-h'].includes(args[0])) { console.log(usage); return 0; }
  let config: ReturnType<typeof options>;
  try { config = options(args); }
  catch (error) { console.error((error as Error).message + '\n' + usage); return 2; }
  const report = await compareFiles(config.files[0],config.files[1],config.roots);
  // Resolve against this installation, never the contract directory or caller's working directory.
  const provider = config.explain && report.findings.length
    ? configuredProvider(new URL('../../.env', import.meta.url)) : undefined;
  const explanations = config.explain ? await explain(report.findings, provider) : undefined;
  // The model never receives consumer paths, bindings, source snippets or analysis results.
  const impact = config.consumers ? await analyzeConsumers(config.consumers, report.findings) : undefined;
  if (impact && explanations) {
    for (const record of explanations.records) record.limitations = limitsFor(impact);
  }
  const body = (config.format === 'json'
    ? JSON.stringify({...report, explanations, impact},null,2) : render(report, config.format === 'markdown', explanations, impact)) + '\n';
  if (config.output) await writeReport(config.output,body,report,config);
  else process.stdout.write(body);
  return report.exitCode;
}

try { process.exitCode = await main(process.argv.slice(2)); }
catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; }
