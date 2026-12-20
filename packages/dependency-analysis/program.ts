import { posix } from 'node:path';
import ts from 'typescript';

const root = '/snapshot/';
export const fileOf = (node: ts.Node) => node.getSourceFile().fileName.slice(root.length);

export function relativeCandidates(name: string, from: string) {
  if (!/^\.\.?\//.test(name)) return [];
  const path = posix.join(posix.dirname(from),name);
  const base = path.replace(/\.jsx?$/,'');
  return [path,base+'.ts',base+'.tsx',base+'/index.ts',base+'/index.tsx'];
}

export function link(sources: Map<string,string>) {
  // No ts.sys, default library, tsconfig, plugins or disk-based fallback. Even
  // triple-slash references can only address files in the verified snapshot.
  const files = new Map<string,ts.SourceFile>();
  for (const [name,text] of sources) {
    const path = root + name;
    files.set(path,ts.createSourceFile(path,text,ts.ScriptTarget.ESNext,true));
  }
  function resolve(name: string, from: string) {
    const resolvedFileName = relativeCandidates(name,from).find(p => files.has(p));
    if (resolvedFileName) return {resolvedFileName};
  }
  const host: ts.CompilerHost = {
    getSourceFile: path => files.get(path),
    getDefaultLibFileName: () => '',
    writeFile: () => { throw new Error('Read-only snapshot'); },
    getCurrentDirectory: () => root,
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: path => files.has(path),
    readFile: path => files.get(path)?.text,
    resolveModuleNames: (names,from) => names.map(name => resolve(name,from))
  };
  const program = ts.createProgram([...files.keys()],{
    noLib:true, types:[], noEmit:true, target:ts.ScriptTarget.ESNext, module:ts.ModuleKind.ESNext,
    moduleDetection:ts.ModuleDetectionKind.Force, jsx:ts.JsxEmit.Preserve
  },host);
  return {program, checker:program.getTypeChecker(), files:[...files.values()], resolve};
}

export function enclosing(node: ts.Node) {
  return ts.findAncestor(node,ts.isFunctionLike);
}

export function functionName(node: ts.Node) {
  const fn = enclosing(node);
  if (!fn) return '<module>';
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text.slice(0,160);
  if (ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name)) return fn.parent.name.text.slice(0,160);
  return '<anonymous>';
}

export function site(node: ts.Node) {
  const file = node.getSourceFile();
  const {line,character} = file.getLineAndCharacterOfPosition(node.getStart(file));
  return {file:fileOf(node), line:line+1, column:character+1, function:functionName(node)};
}

export function snippet(node: ts.Node) {
  // Capture the expression only. Adjacent lines and trailing comments can
  // contain unrelated private data.
  return node.getText().replace(/\s+/g,' ').slice(0,180);
}

export function staticText(expr: ts.Node | undefined) {
  return expr && ts.isStringLiteralLike(expr) ? expr.text : undefined;
}

export function nameOf(name: ts.PropertyName | ts.BindingName) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return staticText(name.expression);
}
