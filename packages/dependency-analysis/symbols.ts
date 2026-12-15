import ts from 'typescript';
import { staticText } from './program.ts';
import type { Imported } from './registration.ts';

export function isConst(decl: ts.VariableDeclaration) {
  return ts.isVariableDeclarationList(decl.parent) && !!(decl.parent.flags & ts.NodeFlags.Const);
}

export function symbols(checker: ts.TypeChecker, writes: Set<ts.Symbol>) {
  function declaration(id: ts.Identifier) {
    let sym = checker.getSymbolAtLocation(id);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    const list = sym?.declarations;
    if (list?.length === 1) return list[0];
  }

  function imported(id: ts.Identifier, typeOnly = false, member?: string): Imported | undefined {
    const defs = checker.getSymbolAtLocation(id)?.declarations;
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
    const symbol = checker.getSymbolAtLocation(id);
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

  return {declaration,imported,wrapper,written};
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
