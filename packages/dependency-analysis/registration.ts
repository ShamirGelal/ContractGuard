import { createHash } from 'node:crypto';
import { lstatSync, openSync, closeSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

export type Imported = { module: string; export: string };
export type SDKSource = Imported & {
  kind: 'constructor' | 'factory' | 'instance' | 'type';
  from?: string;
  member?: string;
};
export type SDK = {
  sources?: SDKSource[];
  protocol?: 'octokit';
  autoDetect?: boolean;
  response?: 'data';
};
export type Binding = {
  operation: string;
  status?: string;
  origin?: string;
  baseParameter?: { file: string; function: string; parameter: string };
  client?: Imported & { method?: string };
  sdk?: { name: string; method: string; aliases?: string[] };
  request?: { file: string; function: string };
  model?: Imported;
};
export type Registration = {
  repository: string; files: Record<string,string>; bindings: Binding[]; sdks?: Record<string,SDK>;
};
export type Snapshot = { registration: Registration; revision: string; sources: Map<string,string> };

export const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const identifier = (x: unknown) => typeof x === 'string' && /^[a-zA-Z_$][\w$]{0,119}$/.test(x);
const moduleName = (x: unknown) => typeof x === 'string' && /^@?[\w-][\w./-]{0,159}$/.test(x);
const object = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
const keys = (x: object, names: string[]) => object(x) && Object.keys(x).every(k => names.includes(k));

export function sourcePath(path: string) {
  return path.length <= 220 && /\.tsx?$/.test(path) && !/\.d\.ts$/.test(path) &&
    path.split('/').every(part => /^[a-zA-Z0-9_@][a-zA-Z0-9_@. -]*$/.test(part) &&
      !/[. ]$/.test(part) && !/^(?:node_modules|con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(part));
}

function validSDKSource(v: SDKSource, files: Record<string,string>) {
  if (!keys(v,['module','export','kind','from','member']) || !identifier(v.export) ||
      !['constructor','factory','instance','type'].includes(v.kind) ||
      (v.member !== undefined && (v.kind !== 'type' || !identifier(v.member)))) return false;
  if (v.from === undefined) return moduleName(v.module);
  // A relative source is an assertion about one exact import in one
  // pinned file. It never authorizes reading the omitted module.
  return typeof v.from === 'string' && Object.hasOwn(files,v.from) && typeof v.module === 'string' &&
    v.module.length <= 220 && /^\.\/(?:[\w@-][\w@.-]*\/)*[\w@-][\w@.-]*$/.test(v.module);
}

function validSDK(s: SDK, files: Record<string,string>) {
  return keys(s,['sources','protocol','response','autoDetect']) &&
    (s.autoDetect === undefined || (s.protocol === 'octokit' && typeof s.autoDetect === 'boolean')) &&
    (s.protocol === undefined || s.protocol === 'octokit') && (s.response === undefined || s.response === 'data') &&
    (s.sources === undefined ? s.protocol === 'octokit' && s.autoDetect !== false :
      Array.isArray(s.sources) && s.sources.length > 0 && s.sources.length <= 32 &&
      s.sources.every(v => validSDKSource(v,files)));
}

function methodPath(value: unknown) {
  if (typeof value !== 'string' || value.length > 240) return false;
  const parts = value.split('.');
  return parts.length <= 8 && parts.every(identifier);
}

function validBinding(b: Binding, {files,sdks}: Registration) {
  if (!keys(b,['operation','status','origin','baseParameter','client','model','sdk','request']) ||
      typeof b.operation !== 'string' || b.operation.length > 320 ||
      !/^(GET|POST|PUT|DELETE|HEAD|PATCH|OPTIONS|TRACE) \/[^\s?#\p{Cc}\p{Cf}]*$/u.test(b.operation) ||
      (b.status !== undefined && (typeof b.status !== 'string' || !/^2\d\d$/.test(b.status)))) return false;
  if (b.origin !== undefined) {
    if (typeof b.origin !== 'string' || !/^https?:\/\//.test(b.origin) ||
        !URL.canParse(b.origin) || new URL(b.origin).origin !== b.origin) return false;
  }
  const p = b.baseParameter;
  if (p !== undefined && (!keys(p,['file','function','parameter']) || typeof p.file !== 'string' ||
      !Object.hasOwn(files,p.file) || !identifier(p.function) || !identifier(p.parameter))) return false;
  if (b.client !== undefined && (!keys(b.client,['module','export','method']) ||
      !moduleName(b.client.module) || !identifier(b.client.export) ||
      (b.client.method !== undefined && !identifier(b.client.method)))) return false;
  if (b.model !== undefined && (!keys(b.model,['module','export']) ||
      !moduleName(b.model.module) || !identifier(b.model.export))) return false;
  const s = b.sdk, w = b.request;
  if (s !== undefined && (!keys(s,['name','method','aliases']) || !sdks || !identifier(s.name) ||
      !Object.hasOwn(sdks,s.name) || !methodPath(s.method) ||
      (s.aliases !== undefined && (!Array.isArray(s.aliases) || s.aliases.length > 16 ||
        !s.aliases.every(methodPath) || new Set([s.method,...s.aliases]).size !== s.aliases.length+1)))) return false;
  if (w !== undefined && (!keys(w,['file','function']) || typeof w.file !== 'string' ||
      !Object.hasOwn(files,w.file) || !identifier(w.function))) return false;
  return !!(p || b.origin || b.client || b.model || s || w);
}

function valid(r: Registration) {
  if (!keys(r,['repository','files','bindings','sdks']) || typeof r.repository !== 'string' ||
      !/^[\w-][\w./-]{0,119}$/.test(r.repository) || !object(r.files)) return false;
  if (r.sdks !== undefined && (!object(r.sdks) || Object.keys(r.sdks).length > 8 ||
      !Object.entries(r.sdks).every(([name,s]) => identifier(name) && validSDK(s,r.files)))) return false;
  const files = Object.entries(r.files);
  return files.length > 0 && files.length <= 64 &&
    new Set(files.map(([path]) => path.toLowerCase())).size === files.length &&
    files.every(([path,sha]) => sourcePath(path) && typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha)) &&
    Array.isArray(r.bindings) && r.bindings.length > 0 && r.bindings.length <= 64 &&
    r.bindings.every(b => validBinding(b,r));
}

export class RegistrationError extends Error {}

function read(path: string, limit: number) {
  if (!lstatSync(path).isFile()) throw new RegistrationError('Expected a regular file without links.');
  const fd = openSync(path,'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new RegistrationError('File exceeds the snapshot budget.');
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd,bytes) !== bytes.length || fstatSync(fd).size !== bytes.length) {
      throw new RegistrationError('File changed during the scan.');
    }
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  } finally { closeSync(fd); }
}

export function sourceText(path: string, remaining = 262_144) {
  return read(path,Math.min(remaining,262_144)).replaceAll('\r\n','\n');
}

// Each manifest authorizes an exact set of files beneath its own directory.
// Hash the same immutable strings the compiler will see, including on CRLF checkouts.
export function registrations(file: string): Registration[] {
  const doc = JSON.parse(read(file,65_536));
  if (!keys(doc,['version','consumers']) || doc.version !== 1 ||
      !Array.isArray(doc.consumers) || !doc.consumers.length || doc.consumers.length > 8 ||
      !doc.consumers.every(valid) ||
      new Set(doc.consumers.map((r: Registration) => r.repository)).size !== doc.consumers.length) {
    throw new RegistrationError('Invalid consumer registration. Check version, file hashes and API bindings.');
  }
  return doc.consumers;
}

export function boundedSource(root: string, name: string, remaining: number) {
  if (!sourcePath(name)) throw new RegistrationError('Invalid consumer path.');
  let path = root;
  for (const part of name.split('/')) {
    path = join(path,part);
    if (lstatSync(path).isSymbolicLink()) throw new RegistrationError('Linked consumer paths are unsupported.');
  }
  if (relative(path,realpathSync.native(path))) throw new RegistrationError('Unexpected physical path.');
  return sourceText(path,remaining);
}

export function snapshot(file: string, registration: Registration): Snapshot {
  const root = realpathSync.native(dirname(file));
  const sources = new Map<string,string>();
  let remaining = 1_048_576;
  const names = Object.keys(registration.files).sort();
  for (const name of names) {
    const text = boundedSource(root,name,remaining);
    remaining -= Buffer.byteLength(text);
    if (hash(text) !== registration.files[name]) {
      throw new RegistrationError('Snapshot hash mismatch for ' + name + '. Review the source before updating its pin.');
    }
    sources.set(name,text);
  }
  const revision = 'sha256:' + hash(JSON.stringify(names.map(name => [name,registration.files[name]])));
  return {registration,revision,sources};
}
