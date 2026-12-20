import ts from 'typescript';
import type { Binding, Registration } from './registration.ts';
import type { Gap, Match, TraceStep } from './report.ts';
import { fileOf, functionName, nameOf, site, staticText, type link } from './program.ts';

import { bindingPath, literalMember, symbols, isConst, returned } from './symbols.ts';
import { sdkResolver } from './sdk.ts';
import { httpWrappers } from './http.ts';
import { assignedBranch, branchResult, truth, type Frame } from './branches.ts';

type Issue = (reason: Gap['reason'], node: ts.Node) => void;
type Flow = {
  binding: Binding;
  via: Match['via'];
  source: ts.Node;
  kind: 'http' | 'body' | 'envelope' | 'pages';
  pending: boolean;
  path: string[];
  steps?: TraceStep[];
  lastRead?:ts.Node;
  conditional?: true;
};
type Result = Flow[] | null | undefined;

function step(f:Flow, action:TraceStep['action'], at:ts.Node):Flow {
  return {...f,steps:[...f.steps ?? [],{action,...site(at)}]};
}

function transform(flows: Result, fn: (flow: Flow) => Flow | undefined): Result {
  if (!flows) return flows;
  const mapped = flows.flatMap(f=>fn(f) ?? []);
  return mapped.length ? mapped : undefined;
}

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

export function tracer(program: ReturnType<typeof link>, registration: Registration, issue: Issue, writes: Set<ts.Symbol>) {
  const {checker} = program;
  const {bindings} = registration;
  const lookup = symbols(checker,writes);
  const {declaration,imported,wrapper} = lookup;
  const sdk = sdkResolver(program,registration,lookup,issue);
  const http = httpWrappers(checker,lookup,bindings,issue);
  const counts = new Map<ts.Symbol,number>();
  function index(n:ts.Node, assigned:boolean) {
    lookup.index(n);
    if (assigned && ts.isIdentifier(n)) {
      const sym = checker.getSymbolAtLocation(n);
      if (sym) counts.set(sym,(counts.get(sym) ?? 0)+1);
    }
    sdk.index(n,assigned);
    http.index(n,assigned);
  }
  const editedTuples = new Set<ts.CallExpression>();

  function invalidate(base: ts.Expression) {
    sdk.invalidate(base);
    http.invalidate(base);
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

  function match(list: Binding[], source: ts.Node, via: Match['via']): Flow[] | undefined {
    if (list.length > 1) { issue('ambiguous-binding',source); return; }
    if (list.length === 1) return [{
      binding:list[0],via,source,kind:via === 'fetch' ? 'http' : 'body',
      pending:via !== 'generated-model',path:[]
    }];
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

  function fetchCall(node: ts.CallExpression): Result {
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

  function property(flow: Flow, key: string, at:ts.Node): Flow | undefined {
    if (flow.pending) return;
    if (flow.kind === 'envelope' && key === 'data') return {...step(flow,'unwrap',at),kind:'body'};
    if (flow.kind === 'body') return {...step(flow,'read',at),lastRead:at,path:[...flow.path,key]};
  }

  // Promise.all preserves positions, even when an unrelated element is
  // unresolved. A spread, mutable tuple or shadowed Promise defeats the proof.
  function tuple(n: ts.Expression, index: number, depth: number, frame?: Frame, awaited = false): Result {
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
    return transform(trace(items.elements[index],depth+1,frame),f=>({...step(f,'tuple',items.elements[index]),pending:false}));
  }

  function choose(condition:ts.Expression, yes:ts.Expression, no:ts.Expression, depth:number, frame?:Frame): Result {
    const known = truth(condition,lookup,checker,frame);
    if (known !== undefined) return trace(known ? yes : no,depth+1,frame);
    const left = trace(yes,depth+1,frame), right = trace(no,depth+1,frame);
    if (!left || !right) {
      if (left || right) issue('unsupported-flow',condition);
      return;
    }
    if (left.length + right.length > 8) { issue('trace-limit',condition); return; }
    return [...left,...right].map(f=>({...f,conditional:true}));
  }

  // Walk backwards from a read to its producer. Awaiting the fetch and
  // awaiting the parsed JSON body are distinct steps. Null denotes a known
  // different producer. Undefined leaves provenance unresolved.
  let budget = 120_000;
  function trace(n: Input, depth = 0, frame?: Frame): Result {
    if (--budget < 0) throw new Error('Work limit');
    if (depth > 24) { issue('trace-limit',n); return; }
    const next = (expr: Input) => trace(expr,depth+1,frame);
    if (ts.isObjectLiteralExpression(n)) return null;
    if (ts.isConditionalExpression(n)) return choose(n.condition,n.whenTrue,n.whenFalse,depth,frame);
    if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression(n)) return next(n.expression);
    if (ts.isAsExpression(n) || ts.isTypeAssertionExpression(n)) {
      if (n.type.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
      return next(n.expression);
    }
    if (ts.isAwaitExpression(n)) {
      return transform(next(n.expression),f=>({...f,pending:false}));
    }
    if (ts.isBindingElement(n)) {
      // A wrapper can receive an envelope directly or as a named member
      // of an object literal. Only substitute at this exact invocation.
      const selection = bindingPath(n);
      if (selection && ts.isParameter(selection.root) && ts.isObjectBindingPattern(selection.root.name)) {
        const flows = fromArguments(selection.root,selection.path,depth,frame);
        if (flows !== undefined) return flows;
      }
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
      return transform(flow,f=>property(f,key,n.propertyName ?? n.name));
    }
    if (ts.isIdentifier(n) || ts.isParameter(n)) {
      const d = ts.isParameter(n) ? n : declaration(n);
      if (!d) return;
      if (ts.isParameter(d)) {
        if (ts.isIdentifier(n) && writes.has(checker.getSymbolAtLocation(n)!)) { issue('mutable',n); return; }
        const type = d.type;
        if (type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
        const flows = fromArguments(d,[],depth,frame);
        if (flows !== undefined) return flows;
        if (!type || !ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName)) return;
        const src = imported(type.typeName,true);
        if (src) return match(bindings.filter(b => b.model?.module === src.module &&
          b.model.export === src.export),type,'generated-model');
        if (!declaration(type.typeName)) issue('unresolved-symbol',type);
        return;
      }
      if (ts.isBindingElement(d)) {
        if (ts.isIdentifier(n) && lookup.written(n)) { issue('mutable',n); return; }
        return next(d);
      }
      if (!ts.isVariableDeclaration(d)) return;
      if (d.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',d); return; }
      if (!d.initializer) {
        const branch = ts.isIdentifier(n) && assignedBranch(d,n,checker,counts);
        if (branch) return choose(branch.condition,branch.yes,branch.no,depth,frame);
        return;
      }
      const flow = next(d.initializer);
      if (!flow) return flow;
      if (!isConst(d) || (ts.isIdentifier(n) && lookup.written(n))) { issue('mutable',d); return; }
      return transform(flow,f=>step(f,'alias',d.name));
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n)) {
      const flow = next(n.expression);
      if (!flow) return flow;
      const key = ts.isPropertyAccessExpression(n) ? n.name.text : staticText(n.argumentExpression);
      if (key === undefined) { issue('dynamic-key',n); return; }
      return transform(flow,f=>property(f,key,ts.isPropertyAccessExpression(n) ? n.name : n.argumentExpression));
    }
    if (!ts.isCallExpression(n)) return;
    const fn = n.expression;
    if (ts.isIdentifier(fn) && fn.text === 'fetch' && !checker.getSymbolAtLocation(fn)) return fetchCall(n);
    const sdkCall = sdk.call(n);
    if (sdkCall) {
      const flow = match(sdkCall.list,n,sdkCall.pagination ? 'pagination' : 'sdk-instance');
      if (flow) flow[0].kind = sdkCall.pagination ? 'pages' : sdkCall.envelope ? 'envelope' : 'body';
      if (flow && sdkCall.conditional) flow[0].conditional = true;
      return flow;
    }
    const client = clientCall(n);
    if (client !== undefined) return client;
    if (ts.isPropertyAccessExpression(fn) && fn.name.text === 'json' && !n.arguments.length) {
      return transform(next(fn.expression),f=>!f.pending && f.kind === 'http'
        ? {...step(f,'decode',fn.name),kind:'body',pending:true} : undefined);
    }
    if (ts.isPropertyAccessExpression(fn) && fn.name.text === 'then' && n.arguments.length===1) {
      const handler = n.arguments[0];
      if (!ts.isArrowFunction(handler) && !ts.isFunctionExpression(handler)) return;
      const result = returned(handler,checker);
      if (!result || !next(fn.expression)?.every(f=>f.pending)) return;
      return transform(next(result),f=>({...step(f,'return',result),pending:true}));
    }
    const wrapped = ts.isIdentifier(fn) ? wrapper(fn) : undefined;
    if (wrapped && ts.isFunctionDeclaration(wrapped)) {
      const bound = registeredRequest(n,wrapped);
      if (bound !== undefined) return bound;
    }
    const inferred = http.call(n);
    if (inferred) {
      const flows = match(inferred.list,n,'request-wrapper');
      if (flows) {
        if (!inferred.decoded) flows[0].kind = 'http';
        else if (inferred.envelope) flows[0].kind = 'envelope';
        if (inferred.decoder) flows[0] = step(flows[0],'decode',inferred.decoder);
        if (inferred.conditional) flows[0].conditional = true;
      }
      return flows;
    }
    if (wrapped) {
      if (!wrapped.body || wrapped.asteriskToken) return;
      if (wrapped.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
      const expr = returned(wrapped,checker);
      const branch = !expr && branchResult(wrapped,checker,counts);
      const inner = {call:n,fn:wrapped,outer:frame};
      const flows = expr ? trace(expr,depth+1,inner) : branch
        ? choose(branch.condition,branch.yes,branch.no,depth+1,inner) : undefined;
      const async = wrapped.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword);
      return transform(flows,f=>({...step(f,'return',n),pending:f.pending || !!async}));
    }
  }
  function fromArguments(p:ts.ParameterDeclaration, path:string[], depth:number, frame?:Frame):Result {
    if (p.initializer || p.dotDotDotToken || p.type?.kind===ts.SyntaxKind.AnyKeyword) return;
    const handler = p.parent;
    const call = handler.parent;
    if ((ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) && handler.parameters[0]===p &&
        ts.isCallExpression(call) && call.arguments[0]===handler && ts.isPropertyAccessExpression(call.expression) &&
        call.expression.name.text==='then') {
      let value = transform(trace(call.expression.expression,depth+1,frame),
        f=>f.pending ? {...step(f,'then',p),pending:false} : undefined);
      for (const key of path) value = transform(value,f=>property(f,key,p));
      return value;
    }
    const exact = frame && p.parent === frame.fn;
    const calls = exact ? undefined : lookup.argumentsFor(p,true);
    const args = exact ? frame.call.arguments.some(ts.isSpreadElement) ? undefined :
      [frame.call.arguments[frame.fn.parameters.indexOf(p)]] : calls?.args;
    if (!args) return;
    if (args.length>8) { issue('trace-limit',p); return; }
    const candidates:Flow[] = [];
    for (let arg of args) {
      if (!arg) return;
      const keys = [...path];
      while (keys.length && ts.isObjectLiteralExpression(arg)) {
        const member = literalMember(arg,keys.shift()!);
        if (!member) return;
        arg = member;
      }
      let flows = trace(arg,depth+1,exact ? frame.outer : undefined);
      for (const key of keys) flows = transform(flows,f=>property(f,key,p));
      if (!flows || candidates.length+flows.length>8) return;
      candidates.push(...flows.map(f=>step(step(f,'argument',arg),'parameter',p)));
    }
    if (args.length===1 && !calls?.external) return candidates;
    const [first] = candidates;
    if (candidates.every(f=>f.binding===first.binding && f.kind===first.kind && f.pending===first.pending &&
        JSON.stringify(f.path)===JSON.stringify(first.path))) return candidates.map(f=>({...f,conditional:true}));
  }
  return {trace,index,invalidate,knowsModule:sdk.knowsModule};
}
