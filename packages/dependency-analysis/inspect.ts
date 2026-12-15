import ts from 'typescript';
import type { Finding } from '../engine/report.ts';
import type { Snapshot } from './registration.ts';
import type { Consumer, Gap, Match } from './report.ts';
import { link, nameOf, site, snippet, staticText } from './program.ts';
import { tracer } from './trace.ts';
import { conflict } from './guard.ts';

type Target = { finding: Finding; path: string[]; status?: string };

// Parse the engine's pointer segments, including escaped and nested names.
// A request change can establish a call site but cannot prove a request field use.
function target(finding: Finding): Target | undefined {
  const parts = finding.location.split('/').slice(1).map(p => p.replaceAll('~1','/').replaceAll('~0','~'));
  if (parts[0] !== 'responses' || parts.length <= 4) return {finding,path:[]};
  if (parts[2] !== 'content' || parts[3] !== 'application/json' || parts[4] !== 'schema') return;
  const path: string[] = [];
  for (let i=5; i<parts.length; i+=2) {
    if (parts[i] !== 'properties' || parts[i+1] === undefined) return;
    path.push(parts[i+1]);
  }
  return {finding,path,status:parts[1]};
}

function assigned(node: ts.Node) {
  const parent = node.parent;
  return (ts.isBinaryExpression(parent) && parent.left === node &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
    ts.isDeleteExpression(parent) || ts.isPostfixUnaryExpression(parent) ||
    (ts.isPrefixUnaryExpression(parent) && [ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(parent.operator));
}

export function inspect(snapshot: Snapshot, findings: Finding[]): Consumer {
  const {registration,revision,sources} = snapshot;
  const {bindings,repository} = registration;
  const result: Consumer = {repository,revision,files:sources.size,matches:[],unresolved:[]};
  const seen = new Set<string>();
  function gap(reason: Gap['reason'], node?: ts.Node, fingerprint?: string) {
    const item = {reason,at:node && site(node),fingerprint};
    const key = JSON.stringify(item);
    if (seen.has(key)) return;
    if (seen.size >= 500) throw new Error('Unresolved evidence limit');
    seen.add(key);
    result.unresolved.push(item);
  }
  const targets: Target[] = [];
  for (const f of findings) {
    const t = target(f);
    if (!t) gap('unsupported-location',undefined,f.fingerprint);
    else if (!bindings.some(b => b.operation === f.operation && (!t.status || (b.status ?? '200') === t.status))) {
      gap('unmapped-operation',undefined,f.fingerprint);
    } else targets.push(t);
  }
  if (!targets.length) return result;

  const program = link(sources);
  const {checker} = program;
  for (const file of program.files) {
    if (program.program.getSyntacticDiagnostics(file).length) gap('syntax',file);
  }
  if (result.unresolved.some(g => g.reason === 'syntax')) {
    result.error = 'Source has TypeScript syntax errors.';
    return result;
  }
  // A reassigned parameter or an explicit mutation through an alias makes
  // the original value unreliable. Invalidate the producer conservatively.
  const writes = new Set<ts.Symbol>();
  const mutations = new Set<ts.Node>();
  const {trace,index,invalidate} = tracer(program,registration,gap,writes);
  const names = new Set(targets.flatMap(t => t.path));
  let visits = 0;
  let work = 0;
  const edits: ts.Expression[] = [];
  function collectWrites(n: ts.Node) {
    if (++visits > 80_000) throw new Error('Syntax tree limit');
    if (ts.isIdentifier(n) || ts.isPropertyAccessExpression(n)) index(n,assigned(n));
    if (ts.isIdentifier(n) && assigned(n)) {
      const symbol = checker.getSymbolAtLocation(n);
      if (symbol) writes.add(symbol);
    }
    if ((ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) && assigned(n)) edits.push(n.expression);
    ts.forEachChild(n,collectWrites);
  }
  for (const file of program.files) collectWrites(file);
  for (const edit of edits) invalidate(edit);
  for (const edit of edits) {
    const flow = trace(edit);
    if (flow?.kind === 'body' || flow?.kind === 'envelope') { mutations.add(flow.source); gap('mutable',edit); }
  }
  function record(flow: NonNullable<ReturnType<typeof trace>>, path: string[], location: ts.Node,
                  expression: ts.Node, local?: ts.Identifier) {
    for (const {finding:f,path:expected,status} of targets) {
      if (++work > 250_000) throw new Error('Matching limit');
      if (f.operation !== flow.binding.operation || (status && status !== (flow.binding.status ?? '200')) ||
          expected.length !== path.length || !expected.every((p,i) => p === path[i])) continue;
      const guard = local && (ts.isVariableDeclaration(local.parent) ||
        (ts.isBindingElement(local.parent) && ts.isVariableDeclaration(local.parent.parent.parent)))
        ? conflict(checker,f,local) : undefined;
      const match: Match = {
        ...site(location),fingerprint:f.fingerprint,operation:f.operation,property:path,
        symbol:(local?.text ?? path.at(-1) ?? snippet(expression)).slice(0,180),snippet:snippet(expression),
        category:guard ? 'guard-conflict' : path.length ? 'field-read' : 'operation-call',
        via:flow.via,source:site(flow.source),conflict:guard
      };
      if (result.matches.length >= 500) throw new Error('Match limit');
      result.matches.push(match);
    }
  }

  function read(base: ts.Expression | ts.ParameterDeclaration | ts.BindingElement, key: string | undefined,
                at: ts.Node, expr: ts.Node, local?: ts.Identifier) {
    if (key !== undefined && !names.has(key)) return;
    const flow = trace(base);
    if (flow === null) return;
    if (!flow) {
      if (key === undefined) return;
      if (ts.isIdentifier(base)) {
        const decl = checker.getSymbolAtLocation(base)?.declarations?.[0];
        if (!decl) gap('unresolved-symbol',base);
        else if (ts.isVariableDeclaration(decl) && decl.initializer &&
            decl.type?.kind !== ts.SyntaxKind.AnyKeyword && ts.isVariableDeclarationList(decl.parent) &&
            decl.parent.flags & ts.NodeFlags.Const) gap('unsupported-flow',base);
        else if (ts.isParameter(decl) && !decl.type) gap('unresolved-symbol',base);
      } else if (!ts.isObjectLiteralExpression(base)) gap('unsupported-flow',base);
      return;
    }
    if (flow.kind === 'envelope' && !flow.pending) return;
    if (flow.kind !== 'body' || flow.pending) { gap('unsupported-flow',base); return; }
    if (key === undefined) { gap('dynamic-key',at); return; }
    if (mutations.has(flow.source) || assigned(expr)) return;
    // Keep nested calls and their potentially sensitive arguments out of snippets.
    const evidence = ts.isIdentifier(base) && !expr.getText().includes('(') ? expr : at;
    record(flow,[...flow.path,key],at,evidence,local);
  }

  function visit(n: ts.Node) {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) {
      const mod = staticText(n.moduleSpecifier);
      if (mod && !program.resolve(mod,n.getSourceFile().fileName) &&
          !bindings.some(b => b.client?.module === mod || b.model?.module === mod) &&
          !Object.values(registration.sdks ?? {}).some(s=>s.sources.some(v=>!v.from && v.module === mod))) gap('missing-import',n);
    }
    if (ts.isCallExpression(n)) {
      if (n.expression.kind === ts.SyntaxKind.ImportKeyword) gap('unsupported-import',n);
      const flow = trace(n);
      if (flow && flow.source === n) {
        const fn = n.expression;
        const evidence = ts.isPropertyAccessExpression(fn) && fn.getText().includes('(') ? fn.name
          : ts.isElementAccessExpression(fn) ? fn.argumentExpression : fn;
        record(flow,[],fn,evidence);
      }
      // Values passed to arbitrary transforms may escape static tracing.
      if (!flow && !(ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'json')) {
        for (const arg of n.arguments) {
          const value = trace(arg);
          if (value?.kind === 'body' && value.path.length === 0) gap('unsupported-flow',n);
        }
      }
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const prop = ts.isPropertyAccessExpression(n) ? n.name : n.argumentExpression;
      const key = ts.isPropertyAccessExpression(n) ? n.name.text : staticText(n.argumentExpression);
      const d = n.parent;
      const local = ts.isVariableDeclaration(d) && d.initializer === n && ts.isIdentifier(d.name) ? d.name : undefined;
      read(n.expression,key,prop,n,local);
    }
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) && ts.isObjectBindingPattern(n.name)) {
      const base = ts.isVariableDeclaration(n) ? n.initializer : n;
      if (!base) return;
      for (const item of n.name.elements) {
        if (item.dotDotDotToken || item.initializer) {
          if (trace(base)) gap('unsupported-flow',item);
          continue;
        }
        const prop = item.propertyName ?? item.name;
        read(base,nameOf(prop),prop,n.name,ts.isIdentifier(item.name) ? item.name : undefined);
      }
    }
    ts.forEachChild(n,visit);
  }
  for (const file of program.files) visit(file);
  return result;
}
