import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Finding } from '../engine/report.ts';
import { unavailable, type Impact } from './report.ts';

export async function analyzeConsumers(file: string, findings: Finding[], timeout = 10_000): Promise<Impact> {
  if (!findings.length) return {version:1,status:'not-applicable',consumers:[]};
  const failed = unavailable('The consumer analysis worker failed or exceeded its memory budget.');
  try {
    const worker = new Worker(new URL('./worker.ts',import.meta.url),{
      workerData:{file:resolve(file),findings},execArgv:[],
      resourceLimits:{maxOldGenerationSizeMb:256,stackSizeMb:4}
    });
    return await new Promise<Impact>(accept => {
      const timer = setTimeout(() => {
        accept(unavailable('Consumer analysis exceeded the time limit.'));
        void worker.terminate();
      },Math.min(timeout,10_000));
      worker.once('message',(message: Impact) => { clearTimeout(timer); accept(message); });
      worker.once('error',() => { clearTimeout(timer); accept(failed); });
      worker.once('exit',() => { clearTimeout(timer); accept(failed); });
    });
  } catch { return failed; }
}
