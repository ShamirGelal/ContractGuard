import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pins from './snapshots.json' with {type:'json'};
import fresh from './holdout-pins.json' with {type:'json'};
import validation from './validation-pins.json' with {type:'json'};
import replication from './replication-pins.json' with {type:'json'};
import independent from './independent-pins.json' with {type:'json'};
import support from './support.json' with {type:'json'};
import { hash } from '../../../packages/dependency-analysis/registration.ts';

export type Pin = {repository:string; revision:string; license:string; licensePath:string; files:Record<string,string>};
function normalize(list: Array<Omit<Pin,'files'> & {files:object;dependencies?:object}>): Pin[] {
  return list.map(pin => {
    const files: Record<string,string> = {};
    for (const [file,digest] of [...Object.entries(pin.files),...Object.entries(pin.dependencies ?? {})]) {
      if (typeof digest !== 'string') throw new Error('Expected a file digest');
      if (Object.hasOwn(files,file)) throw new Error('Duplicate pinned file');
      files[file] = digest;
    }
    return {...pin,files};
  });
}
export const snapshots = normalize(pins);
export const holdoutPins = normalize(fresh);
export const validationPins = normalize(validation);
export const replicationPins = normalize(replication);
export const independentPins = normalize(independent);
const extra: Record<string,Record<string,string>> = support;
export const linkedPins = snapshots.map(p=>({...p,files:{...p.files,...extra[p.repository]}}));
export const github = 'github/rest-api-description';
export const immich = 'immich-app/immich';
const cache = fileURLToPath(new URL('../../../node_modules/.cache/contractguard-oss/',import.meta.url));
const limit = 20 * 1024 * 1024;

export function verify(data: Buffer, digest: string) {
  if (createHash('sha256').update(data).digest('hex') !== digest) {
    throw new Error('Snapshot SHA-256 mismatch. Stop and review the pinned input.');
  }
}

export function sourceURL(pin: Pin, file: string) {
  if (!/^[\w-]+\/[\w-][\w.-]*$/.test(pin.repository) || !/^[a-f0-9]{40}$/.test(pin.revision) ||
      !file.split('/').every(s => /^[\w-][\w.-]*$/.test(s)) || !/\.(ts|json)$/.test(file) ||
      !Object.hasOwn(pin.files,file) || !/^[a-f0-9]{64}$/.test(pin.files[file])) {
    throw new Error('Invalid source pin');
  }
  return 'https://raw.githubusercontent.com/'+pin.repository+'/'+pin.revision+'/'+file;
}

async function download(url: string) {
  const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(45_000)});
  if (!response.ok || !response.body) throw new Error('HTTP '+response.status+' for '+url);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('Oversized source');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function load(pin: Pin, file: string, online: boolean) {
  const url = sourceURL(pin,file);
  const digest = pin.files[file], name = join(cache,digest);
  try {
    const data = await readFile(name);
    verify(data,digest);
    return data;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    if (!online) throw new Error('Missing pinned input. Re-run this evaluation with --fetch to populate its cache.');
  }
  const data = await download(url);
  verify(data,digest);
  await writeFile(name,data,{flag:'wx'});
  return data;
}

// Store third-party data by digest, never as an installed module. Registration
// preparation parses imports. The worker performs the actual usage analysis.
export async function prepare(online: boolean, selected = snapshots) {
  if (online) await mkdir(cache,{recursive:true});
  const work = selected.flatMap(pin => Object.keys(pin.files).map(file => ({pin,file})));
  const remaining = [...new Map(work.map(item=>[item.pin.files[item.file],item])).values()];
  await Promise.all(Array.from({length:4},async () => {
    for (let item = remaining.shift(); item; item = remaining.shift()) {
      await load(item.pin,item.file,online);
    }
  }));
}

export async function contract(repository: string) {
  const pin = snapshots.find(s=>s.repository===repository)!;
  const file = Object.keys(pin.files).find(p=>p.endsWith('.json'))!;
  return JSON.parse((await load(pin,file,false)).toString('utf8'));
}

export async function materialize(dir: string, pin: Pin) {
  const files: Record<string,string> = {};
  const lines = new Map<string,string[]>();
  for (const path of Object.keys(pin.files)) {
    if (!path.endsWith('.ts')) continue;
    const bytes = await load(pin,path,false);
    const text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes).replaceAll('\r\n','\n');
    const parts = path.split('/');
    await mkdir(join(dir,...parts.slice(0,-1)),{recursive:true});
    await writeFile(join(dir,path),bytes,{flag:'wx'});
    files[path] = hash(text);
    lines.set(path,text.split('\n'));
  }
  return {files,lines};
}
