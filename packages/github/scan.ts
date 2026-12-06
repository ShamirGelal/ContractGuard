import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ContractError, loadSnapshot } from '../contracts/index.ts';
import { compareFiles } from '../engine/compare.ts';
import { inputRecord, Results, type Report } from '../engine/report.ts';
import type { GitHub } from './api.ts';
import type { Target } from './check.ts';
import { snapshot } from './snapshot.ts';

type Entry = { path: string; report: Report };

async function missingSide(path: string, oldRoot: string, newRoot: string, before: boolean, after: boolean) {
  const result = new Results();
  const old = inputRecord(undefined, path);
  const next = inputRecord(undefined, path);
  if (after) {
    result.diagnostic('first-baseline', '', path, 'New contract. There is no previous baseline to compare.');
  } else {
    result.diagnostic(before ? 'deleted' : 'missing', '', path, before
      ? 'The monitored contract was deleted.' : 'The configured contract is absent on both revisions.');
  }
  if (before || after) {
    const root = before ? oldRoot : newRoot;
    try {
      const loaded = await loadSnapshot(join(root, path), {root});
      Object.assign(before ? old : next, inputRecord(loaded, path));
      if (before) result.coverage.oldOperations = loaded.contract.operations.length;
      else result.coverage.newOperations = loaded.contract.operations.length;
    } catch (error) {
      if (!(error instanceof ContractError)) throw error;
      result.diagnostic(error.code, '', path, error.message, error.code === 'unsupported' ? 'partial' : 'invalid');
    }
  }
  return result.report({old, new:next});
}

export async function scan(api: GitHub, target: Target) {
  const temp = await mkdtemp(join(tmpdir(), 'contractguard-pr-'));
  const oldRoot = join(temp, 'old');
  const newRoot = join(temp, 'head');
  const entries: Entry[] = [];
  try {
    const before = await snapshot(api, target.base, target.policy, oldRoot);
    const after = await snapshot(api, target.head, target.policy, newRoot);
    for (const path of target.policy.entries) {
      const report = before.has(path) && after.has(path)
        ? await compareFiles(join(oldRoot, path), join(newRoot, path), {old:oldRoot, new:newRoot})
        : await missingSide(path, oldRoot, newRoot, before.has(path), after.has(path));
      entries.push({path, report});
    }
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Snapshot retrieval failed';
    for (const path of target.policy.entries.slice(entries.length)) {
      const result = new Results();
      result.diagnostic('snapshot', '', path, message, 'error');
      const report = result.report({old:inputRecord(undefined, path), new:inputRecord(undefined, path)});
      entries.push({path, report});
    }
  } finally {
    await rm(temp, {recursive:true, force:true});
  }
  return {version:1, baselinePolicy:'base-tip', target, entries};
}

export type Scan = Awaited<ReturnType<typeof scan>>;
