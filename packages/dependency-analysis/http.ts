import ts from 'typescript';
import type { Binding } from './registration.ts';
import type { Gap } from './report.ts';
import { nameOf, staticText } from './program.ts';
import { bindingPath, isConst, literalMember, projection, type symbols } from './symbols.ts';

type Helper = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;
type Transport = {request:ts.CallExpression; decoded:boolean; envelope:boolean; configurable:boolean; decoder?:ts.Node};
type Issue = (reason:Gap['reason'], at:ts.Node)=>void;

function strip(e:ts.Expression):ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) && e.type.kind !== ts.SyntaxKind.AnyKeyword) e = e.expression;
  return e;
}

// A spread is safe for method resolution only if neither arm can override it.
function excludesMethod(e:ts.Expression, depth=0):boolean {
  if (depth > 6) return false;
  e = strip(e);
  if (ts.isConditionalExpression(e)) return excludesMethod(e.whenTrue,depth+1) && excludesMethod(e.whenFalse,depth+1);
  return ts.isObjectLiteralExpression(e) && e.properties.every(p=>p.name && !ts.isComputedPropertyName(p.name) &&
    nameOf(p.name) !== 'method' && nameOf(p.name) !== '__proto__');
}

// A substitution must occupy complete placeholder segments. A single
// interpolation can supply a pair such as owner/repo. It cannot invent
// literal route components. The caller rejects competing routes.
const hole = '\0';
function fits(pattern:string, path:string) {
  const wanted = pattern.split('/'), parts = path.split('/');
  const parameter = (part:string)=>/^\{[^{}]+\}$/.test(part);
  const pair = wanted.length === parts.length+1;
  if (!pair && wanted.length !== parts.length) return false;
  const match = (i:number,j:number)=>parameter(wanted[j]) ? !!parts[i] : parts[i]===wanted[j];
  if (!pair) return parts.every((_,i)=>match(i,i));
  return parts.some((part,i)=>part===hole && parameter(wanted[i]) && parameter(wanted[i+1]) &&
    parts.every((_,k)=>match(k,k>i ? k+1 : k)));
}

export function httpWrappers(checker:ts.TypeChecker, lookup:ReturnType<typeof symbols>, bindings:Binding[], issue:Issue) {
  const {declaration,written} = lookup;
  const routes = bindings.filter(b=>b.origin);
  const writes = new Map<ts.Symbol,ts.Expression[]>();
  const modified = new Set<ts.Declaration>();
  const summaries = new Map<Helper,Transport|null>();
  let budget = 60_000;

  function index(n:ts.Node, assigned:boolean) {
    if (!routes.length || !assigned || !(ts.isPropertyAccessExpression(n) || ts.isIdentifier(n))) return;
    const symbol = checker.getSymbolAtLocation(ts.isIdentifier(n) ? n : n.name);
    if (!symbol) return;
    const refs = writes.get(symbol) ?? [];
    refs.push(n);
    writes.set(symbol,refs);
  }

  function invalidate(base:ts.Expression) {
    for (let depth=0; depth<24 && ts.isIdentifier(base); depth++) {
      const d = declaration(base);
      if (!d || modified.has(d)) return;
      modified.add(d);
      if (!ts.isVariableDeclaration(d) || !d.initializer || !isConst(d)) return;
      base = strip(d.initializer);
    }
  }

  function definition(e:ts.PropertyAccessExpression) {
    if (e.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
    const symbol = checker.getSymbolAtLocation(e.name);
    if (!symbol || symbol.declarations?.length !== 1) return;
    return {decl:symbol.declarations[0],edits:writes.get(symbol) ?? []};
  }

  function field(e:ts.PropertyAccessExpression) {
    const entry = definition(e);
    if (!entry || !ts.isPropertyDeclaration(entry.decl) || entry.decl.type?.kind===ts.SyntaxKind.AnyKeyword ||
        !(ts.getCombinedModifierFlags(entry.decl) & ts.ModifierFlags.Readonly)) return;
    const {decl,edits} = entry;
    if (!edits.length) return decl.initializer;
    const write = edits[0];
    if (edits.length !== 1 || decl.initializer || !ts.isPropertyAccessExpression(write) ||
        write.expression.kind !== ts.SyntaxKind.ThisKeyword) return;
    const assign = write.parent;
    if (!ts.isBinaryExpression(assign) || assign.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
        !ts.isExpressionStatement(assign.parent)) return;
    const body = assign.parent.parent;
    if (ts.isBlock(body) && ts.isConstructorDeclaration(body.parent) && body.parent.parent === decl.parent) return assign.right;
  }

  function defaultValue(id:ts.Identifier) {
    const decl = declaration(id);
    if (!decl || written(id)) return;
    if (ts.isParameter(decl) && decl.type?.kind!==ts.SyntaxKind.AnyKeyword) return decl.initializer;
    if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent) &&
        ts.isParameter(decl.parent.parent) && decl.parent.parent.type?.kind!==ts.SyntaxKind.AnyKeyword)
      return decl.initializer;
  }

  function nativeFetch(e:ts.Expression) {
    if (ts.isIdentifier(e)) return e.text==='fetch' && !checker.getSymbolAtLocation(e);
    return ts.isPropertyAccessExpression(e) && e.name.text==='fetch' && ts.isIdentifier(e.expression) &&
      e.expression.text==='globalThis' && !checker.getSymbolAtLocation(e.expression)?.declarations?.length;
  }

  // A dominating throw on a failed, anchored path validation establishes
  // the arity of this interpolation. Never run a consumer-supplied regex.
  function checkedSegments(id:ts.Identifier) {
    const d = declaration(id);
    const param = d && ts.isBindingElement(d) ? d.parent.parent : d;
    if (!param || !ts.isParameter(param) || written(id)) return;
    const body = ts.isFunctionLike(param.parent) && 'body' in param.parent && param.parent.body;
    if (!body || !ts.isBlock(body)) return;
    const guard = body.statements[0];
    if (!guard || !ts.isIfStatement(guard) || guard.end>id.pos || guard.elseStatement ||
        !ts.isThrowStatement(guard.thenStatement) || !ts.isPrefixUnaryExpression(guard.expression) ||
        guard.expression.operator!==ts.SyntaxKind.ExclamationToken) return;
    const test = guard.expression.operand;
    if (!ts.isCallExpression(test) || !ts.isPropertyAccessExpression(test.expression) ||
        test.expression.name.text!=='test' || !ts.isRegularExpressionLiteral(test.expression.expression) ||
        test.arguments.length!==1) return;
    let arg = test.arguments[0];
    if (ts.isBinaryExpression(arg) && arg.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken &&
        staticText(arg.right)==='') arg = arg.left;
    if (!ts.isIdentifier(arg) || declaration(arg)!==d) return;
    const pattern = test.expression.expression.text;
    if (!pattern.startsWith('/^') || !pattern.endsWith('$/')) return;
    const parts = pattern.slice(2,-2).split('\\/');
    if (parts.length<=8 && parts.every(p=>/^\\[wd]\+$/.test(p) ||
        /^\[(?:\\[wd]|a-z|A-Z|0-9|[a-zA-Z0-9._])+-?\]\+$/.test(p))) {
      // A nonempty placeholder with a known width cannot itself be
      // expanded by fits() into two separate parameters.
      return parts.map(()=>hole+hole).join('/');
    }
  }

  // JSON.parse(text) is evidence only when the very same local was
  // initialized from await response.text(). Reject fallbacks to other data.
  function parsedText(e:ts.Expression, fn:Helper) {
    const test = ts.isConditionalExpression(e) ? e.condition : undefined;
    if (ts.isConditionalExpression(e)) {
      if (e.whenFalse.kind!==ts.SyntaxKind.NullKeyword) return;
      e = strip(e.whenTrue);
    }
    if (!ts.isCallExpression(e) || e.arguments.length!==1 || !ts.isPropertyAccessExpression(e.expression) ||
        e.expression.name.text!=='parse' || !ts.isIdentifier(e.expression.expression) ||
        e.expression.expression.text!=='JSON' || checker.getSymbolAtLocation(e.expression.expression)) return;
    const arg = e.arguments[0];
    if (!ts.isIdentifier(arg) || written(arg)) return;
    const d = declaration(arg);
    if (!d || !ts.isVariableDeclaration(d) || !isConst(d) || d.type?.kind===ts.SyntaxKind.AnyKeyword ||
        ts.findAncestor(d,ts.isFunctionLike)!==fn || !d.initializer || !ts.isAwaitExpression(d.initializer) ||
        test && (!ts.isIdentifier(test) || declaration(test)!==d)) return;
    const text = d.initializer.expression;
    if (ts.isCallExpression(text) && !text.arguments.length && ts.isPropertyAccessExpression(text.expression) &&
        text.expression.name.text==='text') return strip(text.expression.expression);
  }

  // Follow only a returned native fetch or its parsed JSON. A method
  // called "request" with an unrelated implementation proves nothing.
  function summarize(fn:Helper):Transport | undefined {
    if (!fn.body || fn.asteriskToken || fn.type?.kind === ts.SyntaxKind.AnyKeyword) return;
    let result:ts.Expression;
    if (ts.isBlock(fn.body)) {
      const last = fn.body.statements.at(-1);
      if (!last || !ts.isReturnStatement(last) || !last.expression) return;
      for (const s of fn.body.statements) {
        if (--budget < 0) throw new Error('HTTP work limit');
        if (s===last || ts.isVariableStatement(s)) continue;
        if (ts.isTryStatement(s) && !s.finallyBlock && s.tryBlock.statements.length===1 &&
            ts.isExpressionStatement(s.tryBlock.statements[0]) && s.catchClause?.block.statements.length===1 &&
            ts.isThrowStatement(s.catchClause.block.statements[0])) continue;
        // Response validation must either fall through untouched or throw.
        if (ts.isIfStatement(s) && !s.elseStatement) {
          const arm = s.thenStatement;
          const end = ts.isBlock(arm) ? arm.statements.at(-1) : arm;
          if (end && ts.isThrowStatement(end) && !containsReturn(arm)) continue;
        }
        return;
      }
      result = last.expression;
    } else result = fn.body;
    let e = strip(result);
    const envelope = ts.isObjectLiteralExpression(e);
    if (ts.isObjectLiteralExpression(e)) {
      const body = literalMember(e,'data');
      if (!body) return;
      e = strip(body);
    }
    if (ts.isAwaitExpression(e)) e = strip(e.expression);
    const parsed = parsedText(e,fn);
    const decoded = !!parsed || ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) &&
      e.expression.name.text==='json' && !e.arguments.length;
    if (envelope && (!decoded || !parsed && !ts.isAwaitExpression(e.parent))) return;
    const decoder = decoded ? e : undefined;
    if (parsed) e = parsed;
    else if (decoded && ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression)) e = strip(e.expression.expression);
    if (ts.isIdentifier(e)) {
      const d = declaration(e);
      if (!d || !ts.isVariableDeclaration(d) || d.type?.kind===ts.SyntaxKind.AnyKeyword ||
          ts.findAncestor(d,ts.isFunctionLike)!==fn) return;
      if (d.initializer && isConst(d) && !written(e)) e = strip(d.initializer);
      else {
        const edits = writes.get(checker.getSymbolAtLocation(e)!);
        const assign = edits?.[0].parent;
        if (d.initializer || edits?.length!==1 || !assign || !ts.isBinaryExpression(assign) ||
            assign.operatorToken.kind!==ts.SyntaxKind.EqualsToken || !ts.isExpressionStatement(assign.parent) ||
            !ts.isBlock(assign.parent.parent) || !ts.isTryStatement(assign.parent.parent.parent) ||
            assign.parent.parent.parent.parent!==fn.body) return;
        e = strip(assign.right);
      }
    }
    if (ts.isAwaitExpression(e)) e = strip(e.expression);
    else if (decoded) return;
    if (!ts.isCallExpression(e) || !e.arguments.length || e.arguments.length>2 || e.arguments.some(ts.isSpreadElement)) return;
    let transport:ts.Expression = e.expression;
    let configurable = false;
    if (ts.isIdentifier(transport)) {
      const fallback = defaultValue(transport);
      if (fallback) {
        configurable = true;
        transport = fallback;
      }
    }
    if (ts.isPropertyAccessExpression(transport) && !nativeFetch(transport)) {
      const init = field(transport);
      if (!init) return;
      transport = strip(init);
      if (ts.isBinaryExpression(transport) && transport.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken &&
          ts.isPropertyAccessExpression(transport.left)) {
        configurable = true;
        transport = transport.right;
      }
    }
    if (nativeFetch(transport)) return {request:e,decoded,configurable,envelope,decoder};
  }

  function containsReturn(n:ts.Node):boolean {
    if (--budget < 0) throw new Error('HTTP work limit');
    return ts.isReturnStatement(n) || !!ts.forEachChild(n,containsReturn);
  }

  // A typed receiver can expose a factory's local transport. Resolve the
  // entire type path to a single object member in the pinned implementation.
  function factoryMethod(type:ts.TypeNode, path:string[], depth=0):Helper | undefined {
    if (--budget<0) throw new Error('HTTP work limit');
    if (depth>16 || !path.length) return;
    const view = projection(type,checker);
    if (view) return view.allows(path[0]) ? factoryMethod(view.base,path,depth+1) : undefined;
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
      const d = declaration(type.typeName);
      if (d && ts.isTypeAliasDeclaration(d) && !d.typeParameters) return factoryMethod(d.type,path,depth+1);
      const query = type.typeArguments?.[0];
      if (type.typeName.text==='ReturnType' && !checker.getSymbolAtLocation(type.typeName)?.declarations?.length &&
          type.typeArguments?.length===1 && query && ts.isTypeQueryNode(query) && ts.isIdentifier(query.exprName) &&
          path.length===1) {
        const fn = lookup.wrapper(query.exprName);
        if (!fn?.body || fn.asteriskToken || fn.type?.kind===ts.SyntaxKind.AnyKeyword ||
            fn.modifiers?.some(m=>m.kind===ts.SyntaxKind.AsyncKeyword)) return;
        let result:ts.Expression | undefined;
        if (ts.isBlock(fn.body)) {
          const last = fn.body.statements.at(-1);
          if (!last || !ts.isReturnStatement(last)) return;
          for (const s of fn.body.statements) {
            if (s!==last && !ts.isFunctionDeclaration(s) && containsReturn(s)) return;
          }
          result = last.expression;
        } else result = fn.body;
        if (!result || !ts.isObjectLiteralExpression(result)) return;
        const value = literalMember(result,path[0]);
        if (value && ts.isIdentifier(value)) return lookup.wrapper(value);
        return;
      }
    }
    if (path.length===1) return;
    const member = checker.getPropertyOfType(checker.getTypeAtLocation(type),path[0]);
    if (!member || member.declarations?.length!==1 || writes.has(member)) return;
    const field = member.declarations[0];
    if (ts.isPropertySignature(field) && field.type && !field.questionToken)
      return factoryMethod(field.type,path.slice(1),depth+1);
  }

  function instanceMethod(callee:ts.PropertyAccessExpression) {
    const id = callee.expression;
    if (!ts.isIdentifier(id) || written(id)) return;
    const d = declaration(id);
    if (!d || modified.has(d)) return;
    const selection = ts.isBindingElement(d) ? bindingPath(d) : {root:d,path:[]};
    if (!selection || !ts.isParameter(selection.root) || !selection.root.type ||
        selection.root.initializer || selection.root.dotDotDotToken) return;
    return factoryMethod(selection.root.type,[...selection.path,callee.name.text]);
  }

  function call(node:ts.CallExpression) {
    if (!routes.length || node.arguments.some(ts.isSpreadElement)) return;
    const callee = node.expression;
    const fallback = ts.isIdentifier(callee) && defaultValue(callee);
    const injected = fallback && nativeFetch(fallback);
    let fn:Helper | undefined;
    if (ts.isIdentifier(callee)) fn = lookup.wrapper(callee);
    if (ts.isPropertyAccessExpression(callee)) {
      const entry = definition(callee);
      if (entry && ts.isMethodDeclaration(entry.decl) && !entry.edits.length) fn = entry.decl;
      if (!entry) fn = instanceMethod(callee);
    }
    if (!fn && !injected || injected && (!node.arguments.length || node.arguments.length>2)) return;
    if (fn && !summaries.has(fn)) summaries.set(fn,summarize(fn) ?? null);
    const transport:Transport | null | undefined = injected
      ? {request:node,decoded:false,envelope:false,configurable:true} : fn && summaries.get(fn);
    if (!transport) return;
    const {request,decoded} = transport;
    let conditional = transport.configurable || ts.isPropertyAccessExpression(callee) &&
      callee.expression.kind!==ts.SyntaxKind.ThisKeyword;
    let substituted = !!injected;
    let unsafe = false;

    function argument(id:ts.Identifier) {
      const p = declaration(id);
      if (!p || !ts.isParameter(p) || p.parent!==fn) return;
      if (!ts.isIdentifier(p.name) || written(id) || p.type?.kind===ts.SyntaxKind.AnyKeyword || p.dotDotDotToken) {
        unsafe = true;
        return;
      }
      substituted = true;
      const arg = node.arguments[p.parent.parameters.indexOf(p)] ?? p.initializer;
      if (arg && ts.isIdentifier(arg)) {
        const d = declaration(arg);
        if (d && ts.isVariableDeclaration(d) && isConst(d) && d.initializer && ts.isStringLiteralLike(d.initializer) &&
            d.type?.kind!==ts.SyntaxKind.AnyKeyword && !written(arg)) return d.initializer;
      }
      return arg;
    }

    function method(options?:ts.Expression) {
      if (!options) return 'GET';
      if (ts.isIdentifier(options)) {
        const arg = argument(options);
        if (!arg) {
          const p = declaration(options);
          if (p && ts.isParameter(p) && p.parent===fn && !unsafe) return 'GET';
          return;
        }
        options = arg;
      }
      if (!ts.isObjectLiteralExpression(options)) return;
      let verb = 'GET';
      for (const p of options.properties) {
        if (ts.isSpreadAssignment(p) && excludesMethod(p.expression)) continue;
        if (!p.name || ts.isComputedPropertyName(p.name) || nameOf(p.name)==='__proto__') return;
        if (nameOf(p.name)!=='method') continue;
        const value = ts.isShorthandPropertyAssignment(p) ? p.name :
          ts.isPropertyAssignment(p) ? p.initializer : undefined;
        const text = staticText(value && ts.isIdentifier(value) ? argument(value) : value);
        if (!text) return;
        verb = text.toUpperCase();
      }
      return verb;
    }

    // A pagination loop can establish its first request before the
    // cursor changes. Later pages have no statically known destination.
    function firstPage(id:ts.Identifier, d:ts.VariableDeclaration) {
      const statement = d.parent.parent;
      if (!ts.isVariableStatement(statement) || !ts.isBlock(statement.parent)) return false;
      const list = statement.parent.statements;
      const loop = list[list.indexOf(statement)+1];
      if (!loop || !ts.isWhileStatement(loop) || !ts.isBlock(loop.statement)) return false;
      const test = loop.expression;
      if (!ts.isBinaryExpression(test) || test.operatorToken.kind!==ts.SyntaxKind.ExclamationEqualsEqualsToken ||
          !ts.isIdentifier(test.left) || declaration(test.left)!==d || !ts.isIdentifier(test.right) ||
          test.right.text!=='undefined' || checker.getSymbolAtLocation(test.right)?.declarations?.length) return false;
      const first = loop.statement.statements[0];
      const edits = writes.get(checker.getSymbolAtLocation(id)!);
      return !!first && ts.isVariableStatement(first) && first.declarationList.declarations.length===1 &&
        first.declarationList.declarations[0].initializer===node.parent && ts.isAwaitExpression(node.parent) &&
        edits?.length===1 && edits[0].pos>first.end && edits[0].end<=loop.end;
    }

    function address(expr:ts.Expression,depth=0):string | undefined {
      if (--budget < 0) throw new Error('HTTP work limit');
      if (depth>12) return;
      const e = strip(expr);
      const next = (arg:ts.Expression)=>address(arg,depth+1);
      if ((ts.isAsExpression(e) || ts.isTypeAssertionExpression(e)) && e.type.kind===ts.SyntaxKind.AnyKeyword) {
        unsafe = true;
        return;
      }
      if (ts.isStringLiteralLike(e)) return e.text.includes(hole) ? undefined : e.text;
      if (ts.isNumericLiteral(e)) return e.text;
      if (ts.isIdentifier(e)) {
        const arg = argument(e);
        if (arg) return next(arg);
        const d = declaration(e);
        const segments = checkedSegments(e);
        if (segments) {
          conditional = true;
          return segments;
        }
        if (d && (ts.isParameter(d) || ts.isVariableDeclaration(d)) && d.type?.kind===ts.SyntaxKind.AnyKeyword) {
          unsafe = true;
          return;
        }
        const fallback = defaultValue(e);
        if (fallback && ts.isStringLiteralLike(fallback)) {
          conditional = true;
          return next(fallback);
        }
        if (!d || !ts.isVariableDeclaration(d) || !d.initializer) return;
        if (!isConst(d) || written(e)) {
          if (!firstPage(e,d)) return;
          conditional = true;
        }
        return next(d.initializer);
      }
      if (ts.isPropertyAccessExpression(e)) {
        const init = field(e);
        if (init) return next(init);
      }
      if (ts.isBinaryExpression(e)) {
        if (e.operatorToken.kind===ts.SyntaxKind.QuestionQuestionToken && ts.isPropertyAccessExpression(e.left)) {
          conditional = true;
          return next(e.right);
        }
        if (e.operatorToken.kind===ts.SyntaxKind.PlusToken) {
          const a = next(e.left), b = next(e.right);
          if (a!==undefined && b!==undefined && a.length+b.length<=4096) return a+b;
        }
      }
      if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && e.expression.name.text==='replace' &&
          e.arguments.length===2 && ts.isRegularExpressionLiteral(e.arguments[0]) &&
          e.arguments[0].text===String.raw`/\/+$/` && staticText(e.arguments[1])==='') {
        return next(e.expression.expression)?.replace(/\/+$/,'');
      }
      if (!ts.isTemplateExpression(e) || e.head.text.includes(hole)) return;
      let url = e.head.text;
      for (const part of e.templateSpans) {
        if (/[?#]/.test(url)) return url;
        const value = next(part.expression);
        if (part.literal.text.includes(hole) || url.length>4096) return;
        if (value===undefined) {
          if (!url.endsWith('/') || !/^(?:[/?#]|$)/.test(part.literal.text)) return;
          conditional = true;
        }
        url += (value ?? hole)+part.literal.text;
      }
      return url;
    }

    const verb = method(request.arguments[1]);
    const url = address(request.arguments[0]);
    if (unsafe || !substituted) return;
    if (!verb) { issue('dynamic-method',node); return; }
    const parts = url && /^(https?:\/\/[^/?#\0]+)(\/[^?#]*)(?:[?#].*)?$/.exec(url);
    if (!parts || url.includes('\\') || !URL.canParse(parts[1]) || new URL(parts[1]).origin!==parts[1] ||
        /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(parts[2])) { issue('dynamic-url',node); return; }
    const list = routes.filter(b=>{
      const [http,route] = b.operation.split(' ');
      return b.origin===parts[1] && http===verb && fits(route,parts[2]);
    });
    return {list,decoded,conditional,envelope:transport.envelope,decoder:transport.decoder,request};
  }
  return {index,call,invalidate};
}
