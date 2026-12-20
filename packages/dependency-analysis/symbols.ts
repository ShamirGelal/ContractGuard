import ts from 'typescript';
import { nameOf, staticText } from './program.ts';
import type { Imported } from './registration.ts';

export function isConst(decl: ts.VariableDeclaration) {
  return ts.isVariableDeclarationList(decl.parent) && !!(decl.parent.flags & ts.NodeFlags.Const);
}

// Keep property keys separate from local aliases. Defaults and rest
// patterns can supply values that never came from the original object.
export function bindingPath(element: ts.BindingElement) {
  const path: string[] = [];
  let part = element;
  while (path.length < 16) {
    if (!ts.isObjectBindingPattern(part.parent) || part.initializer || part.dotDotDotToken) return;
    const key = nameOf(part.propertyName ?? part.name);
    if (!key || key.includes('.')) return;
    path.unshift(key);
    const root = part.parent.parent;
    if (ts.isParameter(root) || ts.isVariableDeclaration(root)) return {root,path};
    if (!ts.isBindingElement(root)) return;
    part = root;
  }
}

export function literalMember(obj: ts.ObjectLiteralExpression, key: string) {
  if (obj.properties.some(p=>!p.name || ts.isComputedPropertyName(p.name))) return;
  const members = obj.properties.filter(p=>p.name && nameOf(p.name) === key);
  if (members.length !== 1) return;
  const [member] = members;
  if (ts.isPropertyAssignment(member)) return member.initializer;
  if (ts.isShorthandPropertyAssignment(member) && !member.objectAssignmentInitializer) return member.name;
}

// The snapshot has no default library. Only interpret built-in utility
// types when there is no local definition and the key set is finite.
export function projection(type:ts.TypeNode, checker:ts.TypeChecker) {
  if (!ts.isTypeReferenceNode(type) || !ts.isIdentifier(type.typeName) ||
      checker.getSymbolAtLocation(type.typeName)?.declarations?.length) return;
  const name = type.typeName.text;
  const args = type.typeArguments;
  if (name==='Readonly' && args?.length===1) return {base:args[0],allows:(_key:string)=>true};
  if ((name!=='Pick' && name!=='Omit') || args?.length!==2) return;
  const list = ts.isUnionTypeNode(args[1]) ? args[1].types : [args[1]];
  if (list.length>64) return;
  const keys = list.map(k=>ts.isLiteralTypeNode(k) ? staticText(k.literal) : undefined);
  if (!keys.includes(undefined)) return {base:args[0],allows:(key:string)=>keys.includes(key)===(name==='Pick')};
}

export function symbols(checker: ts.TypeChecker, writes: Set<ts.Symbol>) {
  const references = new Map<ts.Symbol,ts.Identifier[]>();
  function symbolOf(id: ts.Identifier) {
    return ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
      ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id);
  }
  function declaration(id: ts.Identifier) {
    let sym = symbolOf(id);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const list = sym?.declarations;
    if (list?.length === 1) return list[0];
  }

  function imported(id: ts.Identifier, typeOnly = false, member?: string): Imported | undefined {
    const defs = symbolOf(id)?.declarations;
    if (defs?.length !== 1) return;
    const spec = defs[0];
    let clause: ts.ImportClause, name: string;
    if (ts.isImportSpecifier(spec) && member === undefined) {
      if (!typeOnly && spec.isTypeOnly) return;
      clause = spec.parent.parent;
      name = (spec.propertyName ?? spec.name).text;
    } else if (ts.isNamespaceImport(spec) && member !== undefined) {
      clause = spec.parent;
      name = member;
    } else return;
    if (!typeOnly && clause.isTypeOnly) return;
    const mod = clause.parent;
    if (!ts.isImportDeclaration(mod)) return;
    const module = staticText(mod.moduleSpecifier);
    if (module) return {module,export:name};
  }

  function written(id: ts.Identifier) {
    const symbol = symbolOf(id);
    return !!symbol && writes.has(symbol);
  }

  function wrapper(id: ts.Identifier) {
    if (written(id)) return;
    const decl = declaration(id);
    if (!decl) return;
    if (ts.isFunctionDeclaration(decl)) return decl;
    if (ts.isVariableDeclaration(decl) && isConst(decl) && decl.initializer &&
        (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) return decl.initializer;
  }

  function index(n:ts.Node) {
    if (!ts.isIdentifier(n)) return;
    let symbol = symbolOf(n);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    if (!symbol || !(symbol.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.BlockScopedVariable))) return;
    const refs = references.get(symbol) ?? [];
    refs.push(n);
    references.set(symbol,refs);
  }

  // Compare the declaration identity, including named imports in the pinned
  // graph. Exported functions may have other callers outside the graph.
  function argumentsFor(p:ts.ParameterDeclaration, responses = false) {
    const fn = p.parent;
    if (p.initializer || p.dotDotDotToken || (p.type && !responses)) return;
    const owner = ts.isFunctionDeclaration(fn) ? fn :
      (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(fn.parent) &&
        isConst(fn.parent) ? fn.parent : undefined;
    if (!owner?.name || !ts.isIdentifier(owner.name) || written(owner.name) ||
        !responses && ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Export) return;
    const refs = references.get(checker.getSymbolAtLocation(owner.name)!);
    if (!refs || refs.length > 65) return;
    const i = fn.parameters.indexOf(p);
    const args:ts.Expression[] = [];
    for (const id of refs) {
      if (id === owner.name || ts.isImportSpecifier(id.parent) || ts.isExportSpecifier(id.parent) ||
          ts.isImportClause(id.parent)) continue;
      const call = id.parent;
      if (!ts.isCallExpression(call) || call.expression !== id || !call.arguments[i] ||
          call.arguments.some(ts.isSpreadElement)) return;
      args.push(call.arguments[i]);
    }
    if (args.length) return {args,external:!!(ts.getCombinedModifierFlags(owner) & ts.ModifierFlags.Export) ||
      refs.some(id=>id.getSourceFile()!==owner.getSourceFile() || ts.isExportSpecifier(id.parent))};
  }
  return {declaration,imported,wrapper,written,index,argumentsFor};
}

// The branch cannot contribute a different object or fall through. Permit
// logging before an exit, but never skip a nested control-flow statement.
function exitsWithoutValue(branch: ts.Statement, checker: ts.TypeChecker) {
  let last = branch;
  if (ts.isBlock(branch)) {
    const end = branch.statements.at(-1);
    if (!end || branch.statements.some(s=>s!==end && !ts.isExpressionStatement(s))) return false;
    last = end;
  }
  if (ts.isThrowStatement(last)) return true;
  if (!ts.isReturnStatement(last)) return false;
  const e = last.expression;
  return !e || e.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(e) && e.text === 'undefined' && !checker.getSymbolAtLocation(e)?.declarations?.length);
}

// Follow one possible non-null result. An early exit can prevent the call,
// so the resulting reference is still conditional static evidence.
export function returned(fn: ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction, checker: ts.TypeChecker) {
  if (!fn.body || fn.asteriskToken || fn.type?.kind === ts.SyntaxKind.AnyKeyword) return;
  if (!ts.isBlock(fn.body)) return fn.body;
  const last = fn.body.statements.at(-1);
  if (!last || !ts.isReturnStatement(last)) return;
  for (const stmt of fn.body.statements) {
    if (stmt === last) return last.expression;
    if (ts.isIfStatement(stmt) && !stmt.elseStatement && exitsWithoutValue(stmt.thenStatement,checker)) continue;
    if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) return;
  }
}
