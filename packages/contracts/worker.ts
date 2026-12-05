import { relative, resolve } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { Documents, ContractError, fail } from './input.ts';
import { normalize } from './normalize.ts';

try {
  const { path, root } = workerData;
  const documents = new Documents(root);
  const entry = documents.load(resolve(documents.root, relative(root, path)));
  const result = normalize(documents, entry);
  // Reused responses and examples may appear at many operations in the inspection output.
  let remaining = 16 * 1024 * 1024;
  JSON.stringify(result, (key, value) => {
    remaining -= key.length + (typeof value === 'string' ? value.length : 8);
    if (remaining < 0) fail('limit', entry.id, 'Normalized output limit exceeded');
    return value;
  });
  const files = [...documents.hashes.keys()].sort().map(path => ({ path, sha256: documents.hashes.get(path)! }));
  parentPort!.postMessage({ result: { contract: result, entry: entry.id.slice(0, -1), files } });
} catch (error) {
  const code = error instanceof ContractError ? error.code
    : error instanceof RangeError ? 'limit'
    : error instanceof Error && 'code' in error ? 'io' : 'internal';
  parentPort!.postMessage({ code, message: error instanceof Error ? error.message : String(error) });
}
