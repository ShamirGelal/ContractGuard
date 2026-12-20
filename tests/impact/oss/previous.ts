import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { analyzeConsumers } from '../../../packages/dependency-analysis/index.ts';

// Only --independent-73 uses Git. Load the project's own committed worker
// from a fixed tree, without checking out files over the user's work.
export const previousRevision = 'da15480fb92d06afe7b1b67ebe22f3e1d0ef6d1c';
const modules = ['index','worker','registration','report','inspect','program','trace','sdk','symbols','guard'];

export async function withPreviousAnalyzer(run:(analyze:typeof analyzeConsumers)=>Promise<void>) {
  const cwd = fileURLToPath(new URL('../../../',import.meta.url));
  // The isolated worker needs the same installed TypeScript as the current one.
  const dir = await mkdtemp(join(cwd,'packages','.impact-baseline-'));
  try {
    for (const name of modules) {
      const path = 'packages/dependency-analysis/'+name+'.ts';
      const source = execFileSync('git',['--no-replace-objects','cat-file','blob',previousRevision+':'+path],
        {cwd,windowsHide:true});
      await writeFile(join(dir,name+'.ts'),source,{flag:'wx'});
    }
    const previous = await import(pathToFileURL(join(dir,'index.ts')).href);
    await run(previous.analyzeConsumers);
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
}
