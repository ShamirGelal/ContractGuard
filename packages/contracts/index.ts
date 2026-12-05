import { dirname, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { ContractError, limits, type ErrorCode } from './input.ts';
import type { normalize } from './normalize.ts';

export { ContractError };
export type Contract = ReturnType<typeof normalize>;

type LoadOptions = { root?: string; timeoutMs?: number };
export type Snapshot = { contract: Contract; entry: string; files: { path: string; sha256: string }[] };

export async function loadContract(entry: string, options: LoadOptions = {}): Promise<Contract> {
  return (await loadSnapshot(entry, options)).contract;
}

export async function loadSnapshot(entry: string, options: LoadOptions = {}): Promise<Snapshot> {
  const path = resolve(entry);
  const root = resolve(options.root ?? dirname(path));
  const timeout = options.timeoutMs ?? limits.timeoutMs;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > limits.timeoutMs) {
    throw new RangeError('timeoutMs must be between 1 and ' + limits.timeoutMs);
  }
  return new Promise((accept, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), {
      workerData: { path, root },
      resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 }
    });
    const timer = setTimeout(() => {
      reject(new ContractError('limit', 'Contract loading exceeded the time limit'));
      void worker.terminate();
    }, timeout);
    worker.on('error', error => {
      clearTimeout(timer);
      reject(error instanceof Error && 'code' in error && error.code === 'ERR_WORKER_OUT_OF_MEMORY'
        ? new ContractError('limit', 'Parser memory limit exceeded') : error);
    });
    worker.once('message', (message: { result: Snapshot } | { code: ErrorCode; message: string }) => {
      clearTimeout(timer);
      if ('result' in message) accept(message.result);
      else reject(new ContractError(message.code, message.message));
    });
    worker.once('exit', code => {
      clearTimeout(timer);
      reject(new Error('Parser worker exited before returning a result (exit ' + code + ')'));
    });
  });
}
