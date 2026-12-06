import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { GitHub, validSha } from './api.ts';

export type Config = { root: string; entries: string[] };
const document = /\.(?:json|ya?ml)$/i;

function portable(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 240 && path.split('/').every(p =>
    /^[A-Za-z0-9_][A-Za-z0-9._ -]{0,126}$/.test(p) && !/[. ]$/.test(p) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p));
}

export function config(input: Config): Config {
  if (!input || (input.root !== '.' && !portable(input.root)) || !Array.isArray(input.entries) ||
      !input.entries.length || input.entries.length > 8 ||
      !input.entries.every(p => portable(p) && document.test(p)) ||
      new Set(input.entries.map(p => p.toLowerCase())).size !== input.entries.length) {
    throw new Error('Expected a portable contract root and 1 to 8 distinct JSON or YAML entries');
  }
  return {root: input.root, entries: [...input.entries].sort()};
}

// Read immutable Git objects through the base repository. A PR head is reachable
// through its pull ref, including when the contributor owns the head branch.
export async function snapshot(api: GitHub, revision: string, policy: Config, dest: string) {
  if (!validSha(revision)) throw new Error('Invalid snapshot revision');
  const commit = await api.get('/git/commits/' + revision);
  if (commit.sha !== revision || !validSha(commit.tree?.sha)) throw new Error('GitHub returned a different commit');
  let treeSha: string = commit.tree.sha;

  async function tree(recursive: boolean) {
    const result = await api.get('/git/trees/' + treeSha + (recursive ? '?recursive=1' : ''));
    if (result.sha !== treeSha || result.truncated !== false || !Array.isArray(result.tree) ||
        result.tree.length > 20_000) throw new Error('Incomplete or oversized Git tree');
    return result.tree as {path: string; type: string; mode: string; sha: string; size?: number}[];
  }

  if (policy.root !== '.') {
    for (const part of policy.root.split('/')) {
      const entry = (await tree(false)).find(row => row.path === part);
      if (!entry) return new Set<string>();
      if (entry.mode !== '040000' || entry.type !== 'tree' || !validSha(entry.sha)) throw new Error('Contract root is not a Git directory');
      treeSha = entry.sha;
    }
  }

  const files = (await tree(true)).filter(row => {
    if (row.mode === '120000' || row.mode === '160000') throw new Error('Linked entries inside the contract root are unsupported');
    return row.type === 'blob' && document.test(row.path);
  });
  const names = new Set<string>();
  let bytes = 0;
  for (const file of files) {
    if (!portable(file.path) || !['100644','100755'].includes(file.mode) || !validSha(file.sha) ||
        names.has(file.path.toLowerCase())) throw new Error('Unsupported or ambiguous contract filename');
    names.add(file.path.toLowerCase());
    if (!Number.isSafeInteger(file.size) || file.size! < 0 || file.size! > 1_048_576) throw new Error('Contract file size limit exceeded');
    bytes += file.size!;
  }
  if (files.length > 64 || bytes > 8_388_608) throw new Error('Contract directory exceeds the snapshot budget');
  for (const file of files) {
    const blob = await api.get('/git/blobs/' + file.sha);
    if (blob.sha !== file.sha || blob.encoding !== 'base64' || typeof blob.content !== 'string' ||
        blob.size !== file.size) throw new Error('Unexpected Git blob metadata');
    const data = Buffer.from(blob.content, 'base64');
    const digest = createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
    if (data.length !== file.size || digest !== file.sha) throw new Error('Git blob integrity check failed');
    const path = join(dest, file.path);
    await mkdir(dirname(path), {recursive:true});
    await writeFile(path, data, {flag:'wx'});
  }
  return new Set(files.map(file => file.path));
}
