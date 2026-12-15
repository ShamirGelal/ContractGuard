import ts from 'typescript';
import type { Registration, Imported } from './registration.ts';
import type { Gap } from './report.ts';
import { fileOf, nameOf, staticText, type link } from './program.ts';
import { isConst, returned, type symbols } from './symbols.ts';

type Ref = { name:string; kind:'constructor'|'factory'|'instance'|'container'; path:string[] };
type Resolve = (node: ts.Node, depth: number, typeOnly?: boolean) => Ref | undefined;
type Issue = (reason: Gap['reason'], node: ts.Node) => void;

// Resolve the receiver separately from response flow. A method spelling
// alone never establishes which API owns the call.
export function sdkResolver({checker,resolve:resolveImport}: ReturnType<typeof link>, {sdks = {},bindings}: Registration,
    {declaration,imported,wrapper,written}: ReturnType<typeof symbols>, issue: Issue) {
  const entries = Object.entries(sdks);
  const active = entries.length > 0;
  const references = new Map<ts.Symbol,ts.Identifier[]>();
  const assignments = new Map<ts.Symbol,ts.PropertyAccessExpression[]>();
  const changed = new Set<string>();
  let remaining = 120_000;

  function index(n: ts.Node, assigned: boolean) {
    if (!active) return;
    if (ts.isIdentifier(n)) {
      const symbol = checker.getSymbolAtLocation(n);
      if (symbol && symbol.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.BlockScopedVariable)) {
        const refs = references.get(symbol) ?? [];
        refs.push(n);
        references.set(symbol,refs);
      }
    }
    if (assigned && ts.isPropertyAccessExpression(n)) {
      const symbol = checker.getSymbolAtLocation(n.name);
      if (!symbol) return;
      const writes = assignments.get(symbol) ?? [];
      writes.push(n);
      assignments.set(symbol,writes);
    }
  }

  function registered(src: Imported | undefined, at: ts.Node, typeOnly: boolean): Ref | undefined {
    if (!src) return;
    const found = entries.flatMap(([name,s])=>s.sources.filter(v=>v.module === src.module &&
      v.export === src.export && (typeOnly || v.kind !== 'type') &&
      (!v.from || (v.from === fileOf(at) && !resolveImport(v.module,at.getSourceFile().fileName))))
      .map(v=>({name,kind:v.kind,member:v.member})));
    if (found.length > 1) { issue('ambiguous-binding',at); return; }
    if (found.length) {
      const {name,kind,member} = found[0];
      if (member) return {name,kind:'container',path:[member]};
      return {name,kind:kind === 'type' ? 'instance' : kind,path:[]};
    }
  }

  // An untyped parameter can only inherit an SDK from a private function
  // whose references are all direct calls passing the same registered SDK.
  function forwarded(p: ts.ParameterDeclaration, depth: number): Ref | undefined {
    const fn = p.parent;
    if (p.initializer || p.dotDotDotToken || p.type || !ts.isIdentifier(p.name)) return;
    const owner = ts.isFunctionDeclaration(fn) ? fn :
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) &&
        isConst(fn.parent) ? fn.parent : undefined;
    if (!owner?.name || !ts.isIdentifier(owner.name) || written(owner.name) ||
        ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Export) return;
    const refs = references.get(checker.getSymbolAtLocation(owner.name)!);
    if (!refs || refs.length > 65) return;
    const i = fn.parameters.indexOf(p);
    let found: Ref | undefined;
    for (const id of refs) {
      if (id === owner.name) continue;
      const call = id.parent;
      if (!ts.isCallExpression(call) || call.expression !== id || !call.arguments[i] ||
          call.arguments.some(ts.isSpreadElement)) return;
      const ref = resolve(call.arguments[i],depth+1);
      if (!ref || ref.kind !== 'instance' || (found && (ref.name !== found.name ||
          ref.path.join('.') !== found.path.join('.')))) return;
      found = ref;
    }
    return found;
  }

  function field(n: ts.PropertyAccessExpression, depth: number) {
    const sym = checker.getSymbolAtLocation(n.name);
    if (!sym || sym.declarations?.length !== 1) return;
    const decl = sym.declarations[0];
    if (!ts.isPropertyDeclaration(decl) && !ts.isParameter(decl)) return;
    const writes = assignments.get(sym) ?? [];
    // Direct constructor assignments may initialize an explicitly typed
    // field. Any later write, even through another method, invalidates it.
    for (const w of writes) {
      const fn = ts.findAncestor(w,ts.isFunctionLike);
      if (!fn || !ts.isConstructorDeclaration(fn) || w.expression.kind !== ts.SyntaxKind.ThisKeyword ||
          !ts.isBinaryExpression(w.parent) || w.parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
        issue('mutable',n); return;
      }
    }
    if (decl.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
    if (decl.type) return resolve(decl.type,depth+1,true);
    if (decl.initializer && !writes.length) return resolve(decl.initializer,depth+1);
    const assign = writes[0]?.parent;
    if (!decl.initializer && writes.length === 1 && assign && ts.isBinaryExpression(assign)) {
      return resolve(assign.right,depth+1);
    }
  }

  const resolve: Resolve = (n,depth,typeOnly=false) => {
    if (--remaining < 0) throw new Error('SDK work limit');
    if (depth > 24) { issue('trace-limit',n); return; }
    const next = (expr: ts.Node) => resolve(expr,depth+1,typeOnly);
    if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) return next(n.expression);
    if (ts.isTypeReferenceNode(n)) {
      // With noLib, TypeScript can synthesize a symbol without declarations
      // for a missing utility type. A local declaration still shadows it.
      if (ts.isIdentifier(n.typeName) && !checker.getSymbolAtLocation(n.typeName)?.declarations?.length &&
          ['InstanceType','ReturnType'].includes(n.typeName.text) && n.typeArguments?.length === 1) {
        const query = n.typeArguments[0];
        if (!ts.isTypeQueryNode(query)) return;
        const ref = next(query.exprName);
        const kind = n.typeName.text === 'InstanceType' ? 'constructor' : 'factory';
        if (ref?.kind === kind) return {...ref,kind:'instance'};
        if (kind === 'factory' && ts.isIdentifier(query.exprName)) {
          const local = wrapper(query.exprName);
          const expr = local && returned(local,checker);
          if (expr && !local?.modifiers?.some(m=>m.kind === ts.SyntaxKind.AsyncKeyword)) {
            const value = resolve(expr,depth+1);
            if (value?.kind === 'instance') return value;
          }
        }
        return;
      }
      const ref = next(n.typeName);
      if (ref?.kind === 'container') return ref;
      if (ref && ref.kind !== 'factory') return {...ref,kind:'instance'};
      return;
    }
    if (ts.isIndexedAccessTypeNode(n) && ts.isLiteralTypeNode(n.indexType)) {
      const key = staticText(n.indexType.literal);
      const ref = next(n.objectType);
      if (ref?.kind === 'instance' && key) return {...ref,path:[...ref.path,key]};
      return;
    }
    if (ts.isIdentifier(n)) {
      if (written(n)) { issue('mutable',n); return; }
      if (typeOnly) {
        // A local type alias and an imported value may legally share a name.
        const defs = checker.getSymbolAtLocation(n)?.declarations;
        const alias = defs?.find(ts.isTypeAliasDeclaration);
        const spec = defs?.find(ts.isImportSpecifier);
        if (defs?.length === 2 && alias && spec) {
          if (!ts.isTypeQueryNode(n.parent)) return next(alias.type);
          const mod = spec.parent.parent.parent;
          const module = ts.isImportDeclaration(mod) && staticText(mod.moduleSpecifier);
          if (module) return registered({module,export:(spec.propertyName ?? spec.name).text},n,true);
        }
      }
      const src = imported(n,typeOnly);
      const ref = registered(src,n,typeOnly);
      if (ref) return ref;
      const d = declaration(n);
      if (!d) return;
      if (typeOnly && ts.isTypeAliasDeclaration(d)) return next(d.type);
      if (ts.isParameter(d)) {
        if (d.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
        return d.type ? resolve(d.type,depth+1,true) : forwarded(d,depth);
      }
      if (ts.isBindingElement(d) && ts.isObjectBindingPattern(d.parent) && !d.dotDotDotToken && !d.initializer) {
        const v = d.parent.parent, key = nameOf(d.propertyName ?? d.name);
        if (ts.isVariableDeclaration(v) && isConst(v) && v.initializer && key && !key.includes('.') &&
            v.type?.kind !== ts.SyntaxKind.AnyKeyword) {
          const obj = next(v.initializer);
          if (obj?.kind === 'instance') return {...obj,path:[...obj.path,key]};
        }
        return;
      }
      if (ts.isVariableDeclaration(d) && d.initializer && isConst(d)) {
        if (d.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return; }
        return next(d.initializer);
      }
      return;
    }
    if (ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isQualifiedName(n)) {
      const obj = ts.isQualifiedName(n) ? n.left : n.expression;
      const key = ts.isQualifiedName(n) ? n.right.text :
        ts.isPropertyAccessExpression(n) ? n.name.text : staticText(n.argumentExpression);
      if (key && ts.isIdentifier(obj)) {
        const src = imported(obj,typeOnly,key);
        if (src) return registered(src,n,typeOnly);
      }
      if (ts.isPropertyAccessExpression(n) && obj.kind === ts.SyntaxKind.ThisKeyword) return field(n,depth);
      const base = next(obj);
      if (!base) return;
      if (!key || key.includes('.')) { issue('dynamic-key',n); return; }
      if (base.kind === 'container' && base.path[0] === key) return {name:base.name,kind:'instance',path:[]};
      if (base.kind === 'instance') return {...base,path:[...base.path,key]};
      return;
    }
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const fn = n.expression;
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(fn) && fn.name.text === 'plugin') {
        const ref = next(fn.expression);
        if (ref?.kind === 'constructor' && sdks[ref.name].protocol === 'octokit') return ref;
        return;
      }
      const ref = next(fn);
      if (ref?.kind === (ts.isNewExpression(n) ? 'constructor' : 'factory')) return {...ref,kind:'instance'};
      if (ts.isCallExpression(n) && ts.isIdentifier(fn)) {
        const local = wrapper(fn);
        if (!local || local.modifiers?.some(m=>m.kind === ts.SyntaxKind.AsyncKeyword)) return;
        if (local.type) return resolve(local.type,depth+1,true);
        const expr = returned(local,checker);
        if (expr) return next(expr);
      }
    }
  };

  // Endpoint.merge prepares options, it does not make a request. Pagination
  // counts once at the outer call and never exposes an ordinary JSON body.
  function endpoint(n: ts.Expression, depth = 0): Ref | undefined {
    if (depth > 24) { issue('trace-limit',n); return; }
    if (ts.isIdentifier(n) && !written(n)) {
      const d = declaration(n);
      if (d && ts.isVariableDeclaration(d) && isConst(d) && d.initializer && !d.type) return endpoint(d.initializer,depth+1);
    }
    if (ts.isCallExpression(n)) {
      const ref = resolve(n.expression,depth);
      if (ref?.path.slice(-2).join('.') === 'endpoint.merge') return {...ref,path:ref.path.slice(0,-2)};
      return;
    }
    return resolve(n,depth);
  }

  // If a property of the SDK itself is overwritten, the registered method
  // identity cannot be relied on, including through an alias.
  function invalidate(base: ts.Expression) {
    if (!active) return;
    const ref = resolve(base,0);
    const access = base.parent;
    const key = ts.isPropertyAccessExpression(access) ? access.name.text :
      ts.isElementAccessExpression(access) ? staticText(access.argumentExpression) : undefined;
    if (ref?.kind === 'instance' || (ref?.kind === 'container' && (key === undefined || ref.path[0] === key))) {
      changed.add(ref.name);
      issue('mutable',base);
    }
  }

  function call(n: ts.CallExpression) {
    if (!active) return;
    const ref = resolve(n.expression,0);
    if (!ref || ref.kind !== 'instance' || changed.has(ref.name)) return;
    const config = sdks[ref.name];
    const octokit = config.protocol === 'octokit';
    let method = ref.path.join('.');
    const pagination = octokit && (method === 'paginate' || method === 'paginate.iterator');
    const request = octokit && method === 'request';
    let route: string | undefined;
    if (pagination || request) {
      const arg = n.arguments[0];
      route = staticText(arg);
      if (route === undefined) {
        const target = pagination && arg && endpoint(arg);
        if (!target || target.name !== ref.name || target.kind !== 'instance') {
          issue('dynamic-method',n); return;
        }
        method = target.path.join('.');
      }
    }
    // Legacy Octokit clients also expose a resource directly on the
    // instance. Keep the entire resource and method, including for aliases
    // passed to paginate. Conflicting registrations remain ambiguous.
    const legacy = octokit && method.split('.').length === 2 && !method.startsWith('rest.');
    const list = bindings.filter(b => b.sdk?.name === ref.name &&
      (route !== undefined ? b.operation === route :
        b.sdk.method === method || (legacy && b.sdk.method === 'rest.'+method)));
    if (list.length) return {list,pagination,envelope:octokit || config.response === 'data'};
  }
  return {index,call,invalidate};
}
