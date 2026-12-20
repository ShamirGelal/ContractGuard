import { parentPort, workerData } from 'node:worker_threads';
import { inspect } from './inspect.ts';
import { registrations, snapshot, RegistrationError } from './registration.ts';
import { unavailable, type Consumer, type Impact } from './report.ts';

function run(): Impact {
  const {file,findings} = workerData;
  const consumers: Consumer[] = [];
  for (const r of registrations(file)) {
    try {
      consumers.push(inspect(snapshot(file,r),findings));
    } catch (e) {
      consumers.push({repository:r.repository,files:0,matches:[],unresolved:[],
        error:e instanceof RegistrationError ? e.message : 'Could not read or analyze this snapshot within limits.'});
    }
  }
  const status = consumers.every(c => c.error) ? 'unavailable'
    : consumers.some(c => c.error || c.unresolved.length) ? 'partial' : 'analyzed';
  return {version:1,status,consumers};
}

try { parentPort!.postMessage(run()); }
catch (e) {
  parentPort!.postMessage(unavailable(e instanceof RegistrationError ? e.message : 'Could not read the consumer registration.'));
}
