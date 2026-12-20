import ts from 'typescript';
import { isConst, type symbols } from './symbols.ts';

type Choice = {condition:ts.Expression; yes:ts.Expression; no:ts.Expression};
type Wrapper = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
export type Frame = {call:ts.CallExpression; fn:Wrapper; outer?:Frame};

function single(stmt:ts.Statement) {
  return ts.isBlock(stmt) && stmt.statements.length === 1 ? stmt.statements[0] : stmt;
}

// Accept only exhaustive arms that return directly or initialize the
// same local. No fall-through, extra writes, callbacks or loop joins.
export function branchResult(fn:Wrapper, checker:ts.TypeChecker, counts:Map<ts.Symbol,number>): Choice | undefined {
  if (!fn.body || !ts.isBlock(fn.body)) return;
  const list = fn.body.statements;
  const last = list.at(-1);
  if (!last) return;
  const branch = ts.isIfStatement(last) ? last : list.at(-2);
  if (!branch || !ts.isIfStatement(branch)) return;
  const then = single(branch.thenStatement);
  const other = branch.elseStatement ? single(branch.elseStatement) : last;
  const setup = list.slice(0,list.indexOf(branch));
  const condition = branch.expression;
  if (ts.isReturnStatement(then) && ts.isReturnStatement(other) && then.expression && other.expression &&
      (branch === last) === !!branch.elseStatement) {
    if (setup.every(s=>ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.Const))
      return {condition,yes:then.expression,no:other.expression};
    return;
  }
  if (!branch.elseStatement || !ts.isReturnStatement(last) || !last.expression || !ts.isIdentifier(last.expression)) return;
  const local = setup.pop();
  if (!local || !ts.isVariableStatement(local) ||
      !setup.every(s=>ts.isVariableStatement(s) && s.declarationList.flags & ts.NodeFlags.Const)) return;
  return assignedBranch(local.declarationList.declarations[0],last.expression,checker,counts);
}

export function assignedBranch(decl:ts.VariableDeclaration, read:ts.Identifier, checker:ts.TypeChecker,
                               counts:Map<ts.Symbol,number>): Choice | undefined {
  if (!ts.isIdentifier(decl.name) || decl.initializer || decl.type?.kind === ts.SyntaxKind.AnyKeyword ||
      !ts.isVariableDeclarationList(decl.parent) || !(decl.parent.flags & ts.NodeFlags.Let) ||
      decl.parent.declarations.length!==1 || !ts.isVariableStatement(decl.parent.parent)) return;
  const stmt = decl.parent.parent, block = stmt.parent;
  if (!ts.isBlock(block) && !ts.isSourceFile(block)) return;
  const branch = block.statements[block.statements.indexOf(stmt)+1];
  if (!branch || !ts.isIfStatement(branch) || !branch.elseStatement || read.pos < branch.end) return;
  const id = checker.getSymbolAtLocation(decl.name);
  if (!id || counts.get(id)!==2 || id.declarations?.length !== 1 || checker.getSymbolAtLocation(read) !== id) return;
  function assigned(stmt:ts.Statement) {
    const e = ts.isExpressionStatement(stmt) && stmt.expression;
    if (e && ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(e.left) && checker.getSymbolAtLocation(e.left) === id) return e.right;
  }
  const yes = assigned(single(branch.thenStatement)), no = assigned(single(branch.elseStatement));
  if (yes && no) return {condition:branch.expression,yes,no};
}

// Specialize only literal arguments and immutable aliases. Unknown inputs
// must keep both alternatives, even if one route has no changed fields.
export function truth(expr:ts.Expression, lookup:ReturnType<typeof symbols>, checker:ts.TypeChecker,
                      frame?:Frame, depth=0): boolean | undefined {
  if (depth > 12) return;
  if (ts.isParenthesizedExpression(expr)) return truth(expr.expression,lookup,checker,frame,depth+1);
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.ExclamationToken) {
    const value = truth(expr.operand,lookup,checker,frame,depth+1);
    if (value !== undefined) return !value;
    return;
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword || expr.kind === ts.SyntaxKind.NullKeyword) return false;
  if (ts.isStringLiteralLike(expr)) return !!expr.text;
  if (ts.isNumericLiteral(expr)) return !!Number(expr.text);
  if (!ts.isIdentifier(expr) || lookup.written(expr)) return;
  if (expr.text === 'undefined' && !checker.getSymbolAtLocation(expr)?.declarations?.length) return false;
  const d = lookup.declaration(expr);
  if (d && ts.isVariableDeclaration(d) && isConst(d) && d.initializer)
    return truth(d.initializer,lookup,checker,frame,depth+1);
  if (d && ts.isParameter(d) && frame && d.parent === frame.fn && ts.isIdentifier(d.name) &&
      !d.initializer && !d.dotDotDotToken && !frame.call.arguments.some(ts.isSpreadElement)) {
    const arg = frame.call.arguments[d.parent.parameters.indexOf(d)];
    return arg ? truth(arg,lookup,checker,frame.outer,depth+1) : false;
  }
}
