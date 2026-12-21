import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import ts from 'typescript';

const root = '.contractguard/lambda/';
await mkdir(root+'web',{recursive:true});
await cp('apps/web/client/dist',root+'history/client',{recursive:true,force:true});
await cp('apps/history/aws.mjs',root+'history/aws.mjs');
await writeFile(root+'package.json',JSON.stringify({type:'module'}));
for (const path of ['history/record','history/service','web/reports']) {
  const source = await readFile('apps/'+path+'.ts','utf8');
  const {outputText,diagnostics} = ts.transpileModule(source,{fileName:path+'.ts',reportDiagnostics:true,
    compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2023,rewriteRelativeImportExtensions:true}});
  if (diagnostics?.length) throw Error('Cannot compile '+path);
  await writeFile(root+path+'.js',outputText);
}
