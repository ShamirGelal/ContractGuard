import ts from 'typescript';
import type { Finding } from '../engine/report.ts';
import { site, snippet, staticText } from './program.ts';
import type { Conflict } from './report.ts';

// Confine stronger claims to an immutable binding, an immediately following
// throwing guard, and a disjunct that alone rejects the changed primitive.
// A check inside an AND, an unrelated scope, or a fallback is insufficient.
export function conflict(checker: ts.TypeChecker, f: Finding, local: ts.Identifier): Conflict | undefined {
  if (f.ruleId !== 'CG014' || !f.before || !f.after ||
      typeof f.before !== 'object' || Array.isArray(f.before) ||
      typeof f.after !== 'object' || Array.isArray(f.after)) return;
  const original = f.before.type === 'integer' ? 'number' : f.before.type;
  const proposed = f.after.type === 'integer' ? 'number' : f.after.type;
  if (typeof proposed !== 'string' || !['string','number','boolean'].includes(proposed) ||
      !['string','number','boolean'].includes(String(original)) || proposed === original) return;

  let block:ts.Block, index:number;
  if (ts.isParameter(local.parent)) {
    const fn = local.parent.parent;
    if (!(ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) ||
        !fn.body || !ts.isBlock(fn.body) || local.parent.initializer || local.parent.dotDotDotToken) return;
    block = fn.body;
    index = 0;
  } else {
    const decl = ts.findAncestor(local,ts.isVariableDeclaration);
    if (!decl || !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Const) ||
        decl.parent.declarations.length !== 1 || !ts.isVariableStatement(decl.parent.parent)) return;
    const statement = decl.parent.parent;
    if (!ts.isBlock(statement.parent)) return;
    block = statement.parent;
    index = block.statements.indexOf(statement)+1;
  }
  const guard = block.statements[index];
  if (!guard || !ts.isIfStatement(guard) || guard.elseStatement) return;
  const then = guard.thenStatement;
  if (!ts.isThrowStatement(then) && !(ts.isBlock(then) && then.statements.length === 1 &&
      ts.isThrowStatement(then.statements[0]))) return;
  const symbol = checker.getSymbolAtLocation(local);
  const same = (expr: ts.Expression) => !!symbol && ts.isIdentifier(expr) && checker.getSymbolAtLocation(expr) === symbol;
  function rejects(expr: ts.Expression): boolean {
    if (ts.isParenthesizedExpression(expr)) return rejects(expr.expression);
    if (!ts.isBinaryExpression(expr)) return false;
    if (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken) return rejects(expr.left) || rejects(expr.right);
    return expr.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken &&
      ts.isTypeOfExpression(expr.left) && same(expr.left.expression) && staticText(expr.right) === original;
  }
  if (!rejects(guard.expression)) return;
  const after = block.statements[index+1];
  const value = after && ts.isReturnStatement(after) && after.expression;
  let arithmetic;
  if (original === 'number' && value && ts.isBinaryExpression(value) &&
      [ts.SyntaxKind.PlusToken,ts.SyntaxKind.MinusToken,ts.SyntaxKind.AsteriskToken,
        ts.SyntaxKind.SlashToken,ts.SyntaxKind.PercentToken].includes(value.operatorToken.kind) &&
      ((same(value.left) && ts.isNumericLiteral(value.right)) || (same(value.right) && ts.isNumericLiteral(value.left)))) {
    arithmetic = site(value);
  }
  return {at:site(guard.expression),test:snippet(guard.expression),rejects:proposed,arithmetic};
}
