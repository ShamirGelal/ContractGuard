import ts from 'typescript';
import type { Binding, Registration } from './registration.ts';
import type { Gap, Match } from './report.ts';
import { fileOf, functionName, nameOf, staticText, type link } from './program.ts';

import { symbols, isConst, returned } from './symbols.ts';
import { sdkResolver } from './sdk.ts';

type Issue = (reason: Gap['reason'], node: ts.Node) => void;
type Flow = {
  binding: Binding;
  via: Match['via'];
  source: ts.Node;
  kind: 'http' | 'body' | 'envelope' | 'pages';
  pending: boolean;
  path: string[];
};

function routeMatches(template: string, path: string) {
  const segments = path.split('/');
  const pattern = template.split('/');
  return segments.length === pattern.length && pattern.every((part,i) =>
    /^\{[^{}]+\}$/.test(part) ? segments[i].length > 0 : segments[i] === part);
}

function method(options?: ts.Expression) {
  if (!options) return 'GET';
  if (!ts.isObjectLiteralExpression(options)) return;
  let value = 'GET';
  for (const member of options.properties) {
    if (!member.name || ts.isComputedPropertyName(member.name)) return;
    if (nameOf(member.name) === 'method') {
      const text = ts.isPropertyAssignment(member) && staticText(member.initializer);
      if (!text) return;
      value = text.toUpperCase();
    }
  }
  return value;
}

type Input = ts.Expression | ts.ParameterDeclaration | ts.BindingElement;
type Frame = {call: ts.CallExpression; outer?: Frame};

export function tracer(program: ReturnType<typeof link>, registration: Registration, issue: Issue, writes: Set<ts.Symbol>) {
  const {checker} = program;
  const {bindings} = registration;
  const lookup = symbols(checker,writes);
  const {declaration,imported,wrapper} = lookup;
  const sdk = sdkResolver(program,registration,lookup,issue);
  const editedTuples = new Set<ts.CallExpression>();

  function invalidate(base: ts.Expression) {
    sdk.invalidate(base);
    // A write to an element of an awaited result changes the positional
    // mapping for every alias of that tuple.
    for (let depth=0; depth<=24; depth++) {
      if (ts.isParenthesizedExpression(base) || ts.isAwaitExpression(base)) {
        base = base.expression;
      } else if (ts.isIdentifier(base)) {
        const d = declaration(base);
        if (!d || !ts.isVariableDeclaration(d) || !isConst(d) || !d.initializer) return;
        base = d.initializer;
      } else {
        if (ts.isCallExpression(base)) editedTuples.add(base);
        return;
      }
    }
  }

  function match(list: Binding[], source: ts.Node, via: Match['via']): Flow | undefined {
    if (list.length > 1) { issue('ambiguous-binding',source); return; }
    if (list.length === 1) return {
      binding:list[0],via,source,kind:via === 'fetch' ? 'http' : 'body',
      pending:via !== 'generated-model',path:[]
    };
  }

  function parameter(id: ts.Identifier,b: Binding) {
    const param = b.baseParameter;
    const decl = declaration(id);
    if (!param || !decl || !ts.isParameter(decl) || !ts.isIdentifier(decl.name) || writes.has(checker.getSymbolAtLocation(id)!) ||
        decl.name.text !== param.parameter || fileOf(decl) !== param.file ||
        functionName(decl) !== param.function || decl.type?.kind !== ts.SyntaxKind.StringKeyword) return false;
    const fn = decl.parent;
    return ts.isFunctionDeclaration(fn) && ts.isSourceFile(fn.parent);
  }

  function fetchCall(node: ts.CallExpression): Flow | undefined | null {
    const [input,options] = node.arguments;
    const verb = method(options);
    if (!verb || node.arguments.length > 2) { issue('dynamic-method',node); return; }
    let address = staticText(input);
    let base: ts.Identifier | undefined;
    if (input && ts.isNewExpression(input) && ts.isIdentifier(input.expression) &&
        input.expression.text === 'URL' && !checker.getSymbolAtLocation(input.expression)) {
      const [route,origin] = input.arguments ?? [];
      const path = staticText(route);
      const url = staticText(origin);
      if (path && /^\/(?!\/)/.test(path) && !path.includes('\\') && input.arguments?.length === 2) {
        if (url && URL.canParse(url)) address = new URL(path,url).href;
        else if (origin && ts.isIdentifier(origin)) { address = path; base = origin; }
      }
    }
    if (!address || (!base && !/^https?:\/\//i.test(address)) ||
        !URL.canParse(address,'https://local.invalid')) { issue('dynamic-url',node); return; }
    const target = new URL(address,'https://local.invalid');
    const routes = bindings.filter(b => {
      const [http,path] = b.operation.split(' ');
      return verb === http && routeMatches(path,target.pathname) &&
        (base ? parameter(base,b) : b.origin === target.origin);
    });
    if (!routes.length) {
      if (base && !bindings.some(b => parameter(base!,b))) { issue('dynamic-url',node); return; }
      return null;
    }
    return match(routes,node,'fetch');
  }

  function clientCall(node: ts.CallExpression) {
    const fn = node.expression;
    const receiver = ts.isPropertyAccessExpression(fn) ? fn.expression : fn;
    const method = ts.isPropertyAccessExpression(fn) ? fn.name.text : undefined;
    if (!ts.isIdentifier(receiver)) return;
    const src = imported(receiver);
    if (!src) {
      const d = declaration(receiver);
      if (d && ts.isParameter(d) && d.type && ts.isTypeLiteralNode(d.type)) return null;
      return;
    }
    const owners = bindings.filter(b => b.client?.module === src.module && b.client.export === src.export);
    if (!owners.length) return;
    const methods = owners.filter(b => b.client?.method === method);
    return methods.length ? match(methods,node,'generated-client') : null;
  }

  function registeredRequest(n: ts.CallExpression, fn: ts.FunctionDeclaration) {
    const owners = bindings.filter(b=>b.request?.file === fileOf(fn) && b.request.function === fn.name?.text);
    if (!owners.length || !ts.isSourceFile(fn.parent)) return;
    const [input,options] = n.arguments;
    const verb = method(options);
    const address = staticText(input);
    if (!verb || n.arguments.length > 2) { issue('dynamic-method',n); return null; }
    if (!address || !/^\/(?!\/)/.test(address) || address.includes('\\') || !URL.canParse(address,'https://local.invalid')) {
      issue('dynamic-url',n); return null;
    }
    const path = new URL(address,'https://local.invalid').pathname;
    const routes = owners.filter(b => {
      const [http,route] = b.operation.split(' ');
      return verb === http && routeMatches(route,path);
    });
    return routes.length ? match(routes,n,'request-wrapper') ?? null : null;
  }

  function property(flow: Flow, key: string): Flow | undefined {
    if (flow.pending) return;
    if (flow.kind === 'envelope' && key === 'data') return {...flow,kind:'body'};
    if (flow.kind === 'body') return {...flow,path:[...flow.path,key]};
  }

  // Promise.all preserves positions, even when an unrelated element is
  // unresolved. A spread, mutable tuple or shadowed Promise defeats the proof.
  function tuple(n: ts.Expression, index: number, depth: number, frame?: Frame, awaited = false): Flow | undefined {
    if (depth > 24) { issue('trace-limit',n); return; }
    if (ts.isAwaitExpression(n)) return tuple(n.expression,index,depth+1,frame,true);
    if (ts.isParenthesizedExpression(n)) return tuple(n.expression,index,depth+1,frame,awaited);
    if (ts.isIdentifier(n) && !lookup.written(n)) {
      const d = declaration(n);
      if (d && ts.isVariableDeclaration(d) && d.initializer && isConst(d) && d.type?.kind !== ts.SyntaxKind.AnyKeyword) {
        return tuple(d.initializer,index,depth+1,frame,awaited);
      }
    }
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
    const fn = n.expression;
    if (!ts.isIdentifier(fn.expression) || fn.expression.text !== 'Promise' || checker.getSymbolAtLocation(fn.expression) ||
        fn.name.text !== 'all') return;
    if (editedTuples.has(n)) { issue('mutable',n); return; }
    const [items] = n.arguments;
    if (!awaited || n.arguments.length !== 1 || !ts.isArrayLiteralExpression(items) ||
        items.elements.some(ts.isSpreadElement) || !items.elements[index]) { issue('unsupported-flow',n); return; }
    const flow = trace(items.elements[index],depth+1,frame);
    if (flow) return {...flow,pending:false};
  }

  // Walk backwards from a read to its producer. Awaiting the fetch and
  // awaiting the parsed JSON body are distinct steps. Null denotes a known
  // different producer. Undefined leaves provenance unresolved.
  let budget = 120_000;
  function trace(n: Input, depth = 0, frame?: Frame): Flow | undefined | null {
    if (--budget < 0) throw new Error('Work limit');
    if (depth > 24) { issue('trace-limit',n); return; }
    const next = (expr: Input) => trace(expr,depth+1,frame);
    if (ts.isObjectLiteralExpression(n)) return null;
    if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n)) return next(n.expression);
    if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) {
      if (n.type.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
      return next(n.expression);
    }
    if (ts.isAwaitExpression(n)) {
      const flow = next(n.expression);
      if (flow) return {...flow,pending:false};
      return flow;
    }
    if (ts.isBindingElement(n)) {
      const owner = n.parent.parent;
      let base: Input;
      if (ts.isVariableDeclaration(owner) && owner.initializer) {
        if (!isConst(owner)) { issue('mutable',owner); return; }
        if (owner.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',owner); return; }
        base = owner.initializer;
      } else if (ts.isBindingElement(owner) || ts.isParameter(owner)) base = owner;
      else return;
      if (ts.isArrayBindingPattern(n.parent)) {
        if (!ts.isExpression(base)) return;
        const item = tuple(base,n.parent.elements.indexOf(n),depth+1,frame);
        if (item && (n.dotDotDotToken || n.initializer)) { issue('unsupported-flow',n); return; }
        return item;
      }
      const flow = next(base);
      if (!flow) return flow;
      if (n.dotDotDotToken || n.initializer) { issue('unsupported-flow',n); return; }
      const key = nameOf(n.propertyName ?? n.name);
      if (key === undefined) { issue('dynamic-key',n); return; }
      return property(flow,key);
    }
    if (ts.isIdentifier(n) || ts.isParameter(n)) {
      const d = ts.isParameter(n) ? n : declaration(n);
      if (!d) return;
      if (ts.isParameter(d)) {
        if (ts.isIdentifier(n) && writes.has(checker.getSymbolAtLocation(n)!)) { issue('mutable',n); return; }
        const type = d.type;
        if (type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
        if (frame && ts.isIdentifier(frame.call.expression) && d.parent === wrapper(frame.call.expression) &&
            !d.dotDotDotToken && !d.initializer && ts.isIdentifier(d.name) && !frame.call.arguments.some(ts.isSpreadElement)) {
          const arg = frame.call.arguments[d.parent.parameters.indexOf(d)];
          if (arg) return trace(arg,depth+1,frame.outer);
        }
        if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
        const src = imported(type.typeName,true);
        if (src) return match(bindings.filter(b => b.model?.module === src.module &&
          b.model.export === src.export),type,'generated-model');
        if (!declaration(type.typeName)) issue('unresolved-symbol',type);
        return;
      }
      if (ts.isBindingElement(d)) return next(d);
      if (!ts.isVariableDeclaration(d) || !d.initializer) return;
      if (d.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',d); return; }
      const flow = next(d.initializer);
      if (!flow) return flow;
      if (!isConst(d) || (ts.isIdentifier(n) && lookup.written(n))) { issue('mutable',d); return; }
      return flow;
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const flow = next(n.expression);
      if (!flow) return flow;
      const key = ts.isPropertyAccessExpression(n) ? n.name.text : staticText(n.argumentExpression);
      if (key === undefined) { issue('dynamic-key',n); return; }
      return property(flow,key);
    }
    if (!ts.isCallExpression(n)) return;
    const fn = n.expression;
    if (ts.isIdentifier(fn) && fn.text === 'fetch' && !checker.getSymbolAtLocation(fn)) return fetchCall(n);
    const sdkCall = sdk.call(n);
    if (sdkCall) {
      const flow = match(sdkCall.list,n,sdkCall.pagination ? 'pagination' : 'sdk-instance');
      if (flow) flow.kind = sdkCall.pagination ? 'pages' : sdkCall.envelope ? 'envelope' : 'body';
      return flow;
    }
    const client = clientCall(n);
    if (client !== undefined) return client;
    if (ts.isPropertyAccessExpression(fn) && fn.name.text === 'json' && !n.arguments.length) {
      const flow = next(fn.expression);
      if (flow && !flow.pending && flow.kind === 'http') return {...flow,kind:'body',pending:true};
      if (!flow) return flow;
      return;
    }
    if (ts.isIdentifier(fn)) {
      const wrapped = wrapper(fn);
      if (!wrapped?.body || wrapped.asteriskToken) return;
      if (wrapped.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
      if (ts.isFunctionDeclaration(wrapped)) {
        const bound = registeredRequest(n,wrapped);
        if (bound !== undefined) return bound;
      }
      const expr = returned(wrapped,checker);
      if (!expr) return;
      const flow = trace(expr,depth+1,{call:n,outer:frame});
      if (flow) return {...flow,pending:flow.pending || !!wrapped.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword)};
      return flow;
    }
  }
  return {trace,index:sdk.index,invalidate};
}
