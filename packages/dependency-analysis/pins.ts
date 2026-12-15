import { realpathSync } from 'node:fs';
import ts from 'typescript';
import { boundedSource, hash, RegistrationError, sourcePath } from './registration.ts';
import { relativeCandidates, staticText } from './program.ts';

// Opt-in registration preparation only. Never expand a registration during
// comparison. The caller must review and pin this exact list first.
export function pinImports(directory: string, seeds: string[]) {
  const root = realpathSync.native(directory);
  const result = new Map<string,string>();
  const absent = new Set<string>();
  const pending = seeds.map(f=>[f.replaceAll('\\','/').replace(/^\.\//,'')]);
  let remaining = 1_048_576;
  for (let i=0; i<pending.length; i++) {
    const entry = i<seeds.length;
    for (const file of pending[i]) {
      if (result.has(file)) break;
      if (!entry && (!sourcePath(file) || absent.has(file))) continue;
      let text: string;
      try { text = boundedSource(root,file,remaining); }
      catch (e) {
        if (entry || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        absent.add(file);
        continue;
      }
      if (result.size >= 64) throw new RegistrationError('More than 64 files. Select a smaller set of entry points.');
      remaining -= Buffer.byteLength(text);
      result.set(file,hash(text));
      const source = ts.createSourceFile(file,text,ts.ScriptTarget.ESNext);
      for (const stmt of source.statements) {
        if (!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) continue;
        const mod = staticText(stmt.moduleSpecifier);
        if (!mod) continue;
        const candidates = relativeCandidates(mod,file);
        if (!candidates.length) continue;
        if (pending.length >= 2048) throw new RegistrationError('Too many imports to prepare a snapshot.');
        pending.push(candidates);
      }
      break;
    }
  }
  if (new Set([...result.keys()].map(k=>k.toLowerCase())).size !== result.size) {
    throw new RegistrationError('Ambiguous casing in consumer paths.');
  }
  return Object.fromEntries([...result].sort(([a],[b])=>a<b?-1:a>b?1:0));
}
