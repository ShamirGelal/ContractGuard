import ts from 'typescript';
import type { Registration, Imported, SDKSource } from './registration.ts';
import type { Gap } from './report.ts';
import { fileOf, nameOf, staticText, type link } from './program.ts';
import { bindingPath, isConst, literalMember, projection, returned, type symbols } from './symbols.ts';

type Ref = { name:string; kind:'constructor'|'factory'|'instance'|'container'; path:string[]; conditional?:true };
type Resolve = (node: ts.Node, depth: number, typeOnly?: boolean) => Ref | undefined;
type Issue = (reason: Gap['reason'], node: ts.Node) => void;

// Only a registration for the Octokit protocol opts into these package
// identities. Explicit mappings own their export, even in a mixed setup.
const octokitSources: SDKSource[] = [
  ...['octokit','@octokit/core','@octokit/rest','@octokit/action'].map(module=>
    ({module,export:'Octokit',kind:'constructor' as const})),
  {module:'@actions/github',export:'getOctokit',kind:'factory'},
  {module:'@actions/github',export:'GitHub',kind:'constructor'},
  {module:'@actions/github/lib/utils',export:'GitHub',kind:'constructor'},
  {module:'probot',export:'Context',kind:'type',member:'octokit'},
  {module:'probot',export:'ProbotOctokit',kind:'type'},
  {module:'actions-toolkit',export:'Toolkit',kind:'type',member:'github'}
];

function methodKey(path: string, octokit: boolean) {
  if (!octokit) return path;
  const qualified = /^[^.]+\.[^.]+$/.test(path) && !path.startsWith('rest.') ? 'rest.'+path : path;
  if (qualified === 'rest.repos.getContents') return 'rest.repos.getContent';
  return qualified === 'rest.repos.compareCommits' ? 'rest.repos.compareCommitsWithBasehead' : qualified;
}

// Resolve the receiver separately from response flow. A method spelling
// alone never establishes which API owns the call.
export function sdkResolver({checker,resolve:resolveImport}: ReturnType<typeof link>, {sdks = {},bindings}: Registration,
    {declaration,imported,wrapper,written,argumentsFor}: ReturnType<typeof symbols>, issue: Issue) {
  const explicit = Object.values(sdks).flatMap(s=>s.sources ?? []);
  const inferred = octokitSources.filter(v=>!explicit.some(s=>s.module===v.module && s.export===v.export));
  const entries = Object.entries(sdks).map(([name,s])=>({
    name, sources:[...(s.sources ?? []),...(s.protocol==='octokit' && s.autoDetect!==false ? inferred : [])]
  }));
  const knowsModule = (mod: string) => entries.some(e=>e.sources.some(v=>!v.from && v.module===mod));
  const active = entries.length > 0;
  const assignments = new Map<ts.Symbol,ts.PropertyAccessExpression[]>();
  const initializations = new Map<ts.Symbol,ts.Identifier[]>();
  const changed = new Set<string>();
  let remaining = 120_000;

  function index(n: ts.Node, assigned: boolean) {
    if (!active) return;
    if (assigned && ts.isIdentifier(n)) {
      const sym = checker.getSymbolAtLocation(n);
      if (sym) {
        const list = initializations.get(sym) ?? [];
        list.push(n);
        initializations.set(sym,list);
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
    const found = entries.flatMap(({name,sources})=>sources.filter(v=>v.module === src.module &&
      v.export === src.export && (typeOnly || v.kind !== 'type') &&
      (!v.from || (v.from === fileOf(at) && !resolveImport(v.module,at.getSourceFile().fileName))))
      .map(v=>({name,kind:v.kind,member:v.member,automatic:inferred.includes(v)})));
    if (found.length > 1) { issue('ambiguous-binding',at); return; }
    if (found.length) {
      const {name,kind,member,automatic} = found[0];
      if (automatic && src.module==='probot' && src.export==='Context')
        return {name,kind:'container',path:['octokit','github']};
      if (member) return {name,kind:'container',path:[member]};
      return {name,kind:kind === 'type' ? 'instance' : kind,path:[]};
    }
  }

  // Only a single plain assignment in an enclosing block can initialize
  // an otherwise uninitialized local before this particular use.
  function initialized(id:ts.Identifier, depth:number):Ref | undefined {
    const d = declaration(id);
    if (!d || !ts.isVariableDeclaration(d) || d.initializer || d.type?.kind===ts.SyntaxKind.AnyKeyword ||
        !ts.isVariableDeclarationList(d.parent) || !(d.parent.flags & ts.NodeFlags.Let)) return;
    const writes = initializations.get(checker.getSymbolAtLocation(id)!);
    if (writes?.length!==1) return;
    const assign = writes[0].parent;
    if (!ts.isBinaryExpression(assign) || assign.operatorToken.kind!==ts.SyntaxKind.EqualsToken ||
        !ts.isExpressionStatement(assign.parent) || !ts.isBlock(assign.parent.parent) ||
        assign.end>=id.pos || d.end>=assign.pos ||
        !ts.findAncestor(id,node=>node===assign.parent.parent) ||
        ts.findAncestor(id,ts.isFunctionLike)!==ts.findAncestor(assign,ts.isFunctionLike)) return;
    const ref = resolve(assign.right,depth+1);
    if (ref?.kind==='instance') return {...ref,conditional:true};
  }

  // No type annotation (including any) supplies evidence here. Require
  // every reference to be a private direct call with the same SDK.
  function forwarded(p: ts.ParameterDeclaration, depth: number, path: string[] = []): Ref | undefined {
    const calls = argumentsFor(p,p.type?.kind===ts.SyntaxKind.AnyKeyword);
    if (!calls || calls.external) return;
    const {args} = calls;
    let found: Ref | undefined;
    for (let arg of args) {
      for (const key of path) {
        if (!ts.isObjectLiteralExpression(arg)) return;
        const member = literalMember(arg,key);
        if (!member) return;
        arg = member;
      }
      const ref = resolve(arg,depth+1);
      if (!ref || ref.kind !== 'instance' || (found && (ref.name !== found.name ||
          ref.path.join('.') !== found.path.join('.')))) return;
      found = ref.conditional || found?.conditional || p.type ? {...ref,conditional:true} : ref;
    }
    return found;
  }

  function project(ref: Ref | undefined, keys: string[]) {
    for (const key of keys) {
      if (ref?.kind === 'container' && ref.path.includes(key)) ref = {name:ref.name,kind:'instance',path:[]};
      else if (ref?.kind === 'instance') ref = {...ref,path:[...ref.path,key]};
      else return;
    }
    return ref;
  }

  function typedMember(type: ts.TypeNode, path: string[], depth: number): Ref | undefined {
    if (depth > 24) { issue('trace-limit',type); return; }
    if (type.kind === ts.SyntaxKind.AnyKeyword) { issue('any',type); return; }
    if (!path.length) return resolve(type,depth+1,true);
    const def = ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !type.typeArguments
      ? declaration(type.typeName) : undefined;
    if (def && ts.isTypeAliasDeclaration(def)) return typedMember(def.type,path,depth+1);
    const fields = ts.isTypeLiteralNode(type) ? type.members :
      def && ts.isInterfaceDeclaration(def) && !def.heritageClauses ? def.members : undefined;
    if (!fields) return project(resolve(type,depth+1,true),path);
    const members = fields.filter(m=>m.name && nameOf(m.name)===path[0]);
    const m = members[0];
    if (members.length === 1 && ts.isPropertySignature(m) && m.type && !m.questionToken) {
      return typedMember(m.type,path.slice(1),depth+1);
    }
  }

  function field(n: ts.PropertyAccessExpression, depth: number) {
    const sym = checker.getSymbolAtLocation(n.name);
    if (!sym || sym.declarations?.length !== 1) return;
    const decl = sym.declarations[0];
    if (ts.isGetAccessorDeclaration(decl) && decl.type && !assignments.has(sym) && decl.body?.statements.length===1) {
      const stmt = decl.body.statements[0];
      if (ts.isReturnStatement(stmt) && stmt.expression && ts.isPropertyAccessExpression(stmt.expression) &&
          stmt.expression.expression.kind===ts.SyntaxKind.ThisKeyword) {
        const inner = resolve(stmt.expression,depth+1);
        const outer = resolve(decl.type,depth+1,true);
        if (inner && outer && inner.name===outer.name && inner.kind===outer.kind &&
            inner.path.join('.')===outer.path.join('.')) return outer;
      }
      return;
    }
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

  // Require the event emitter to be the actual first argument of an
  // imported Probot application, not just an object with an on() method.
  function eventContext(p:ts.ParameterDeclaration) {
    const handler = p.parent, call = handler.parent;
    if (!(ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) || handler.parameters[0]!==p ||
        !ts.isCallExpression(call) || call.arguments[1]!==handler || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.name.text!=='on' || !ts.isIdentifier(call.expression.expression)) return;
    const receiver = call.expression.expression;
    const robot = declaration(receiver);
    if (!robot || !ts.isParameter(robot) || written(receiver) || robot.type || robot.initializer ||
        robot.parent.parameters[0]!==robot || !ts.isVariableDeclaration(robot.parent.parent)) return;
    const type = robot.parent.parent.type;
    const src = type && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && imported(type.typeName,true);
    if (src && src.module==='probot' && src.export==='ApplicationFunction' &&
        inferred.some(v=>v.module==='probot' && v.export==='Context')) {
      return registered({module:'probot',export:'Context'},p,true);
    }
  }

  const resolve: Resolve = (n,depth,typeOnly=false) => {
    if (--remaining < 0) throw new Error('SDK work limit');
    if (depth > 24) { issue('trace-limit',n); return; }
    const next = (expr: ts.Node) => resolve(expr,depth+1,typeOnly);
    if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) return next(n.expression);
    if (ts.isIntersectionTypeNode(n) && n.types.length<=8) {
      const bases = n.types.filter(t=>!ts.isTypeLiteralNode(t));
      const ref = bases.length===1 && next(bases[0]);
      if (!ref || ref.kind!=='container') return;
      const path = ref.path.filter(key=>n.types.every(t=>!ts.isTypeLiteralNode(t) ||
        t.members.every(m=>m.name && nameOf(m.name) && nameOf(m.name)!==key)));
      if (path.length) return {...ref,path};
      return;
    }
    if (ts.isTypeReferenceNode(n)) {
      const view = projection(n,checker);
      if (view) {
        const ref = next(view.base);
        if (ref?.kind!=='container') return;
        const path = ref.path.filter(view.allows);
        if (path.length) return {...ref,path};
        return;
      }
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
      if (key) return project(ref,[key]);
      return;
    }
    if (ts.isIdentifier(n)) {
      if (written(n)) {
        const value = !typeOnly && initialized(n,depth);
        if (value) return value;
        issue('mutable',n); return;
      }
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
        if (d.type?.kind === ts.SyntaxKind.AnyKeyword) { issue('any',n); return forwarded(d,depth); }
        return d.type ? resolve(d.type,depth+1,true) : eventContext(d) ?? forwarded(d,depth);
      }
      if (ts.isBindingElement(d)) {
        const selection = bindingPath(d);
        if (!selection) return;
        const {root,path} = selection;
        if (ts.isParameter(root)) {
          if (root.initializer || root.dotDotDotToken) return;
          return root.type ? typedMember(root.type,path,depth+1) : forwarded(root,depth,path);
        }
        if (isConst(root) && root.initializer && root.type?.kind !== ts.SyntaxKind.AnyKeyword)
          return project(next(root.initializer),path);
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
      return project(base,[key]);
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
    if (ref?.kind === 'instance' || (ref?.kind === 'container' && (key === undefined || ref.path.includes(key)))) {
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
    const key = methodKey(method,octokit);
    const list = bindings.filter(b => b.sdk?.name === ref.name &&
      (route !== undefined ? b.operation === route :
        [b.sdk.method,...(b.sdk.aliases ?? [])].some(path=>methodKey(path,octokit) === key)));
    if (list.length) return {list,pagination,envelope:octokit || config.response === 'data',conditional:ref.conditional};
  }
  return {index,call,invalidate,knowsModule};
}
