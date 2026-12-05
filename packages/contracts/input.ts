import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Source = { file: string; id: string; value: Json };
export type ErrorCode = 'invalid' | 'unsupported' | 'reference' | 'limit' | 'io' | 'internal';

export class ContractError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'ContractError';
    this.code = code;
  }
}

export function fail(code: ErrorCode, at: string, message: string): never {
  throw new ContractError(code, at + ': ' + message);
}

export function child(node: Source, key: string | number): Source {
  const part = String(key).replaceAll('~', '~0').replaceAll('/', '~1');
  if (!part.isWellFormed()) fail('unsupported', node.id, 'Unpaired surrogate in a JSON Pointer key');
  const value = (node.value as Record<string, Json>)[String(key)];
  return { file: node.file, id: node.id + '/' + encodeURIComponent(part), value };
}

export const limits = { fileBytes: 1_048_576, totalBytes: 4_194_304, files: 32,
  depth: 64, nodes: 50_000, timeoutMs: 5_000 } as const;

function decode(text: string, file: string, isJson: boolean, count: () => void): Json {
  if (isJson) {
    // YAML accepts additional syntax. Require the JSON grammar for .json files.
    try { JSON.parse(text); } catch { fail('invalid', file, 'Malformed JSON'); }
  }
  const doc = parseDocument(text, { version: '1.2', schema: 'core', stringKeys: true,
    uniqueKeys: false, prettyErrors: false, resolveKnownTags: false });
  if (doc.errors.length) fail('invalid', file, doc.errors[0].message);
  if (doc.warnings.length) fail('unsupported', file, doc.warnings[0].message);
  if (doc.directives.yaml.version !== '1.2') fail('unsupported', file, 'Expected YAML 1.2');

  function visit(node: unknown, depth: number): Json {
    count();
    if (depth > limits.depth) fail('limit', file, 'Document nesting limit exceeded');
    if (node == null) return null;
    if (!isNode(node) || isAlias(node) || node.tag || ('anchor' in node && node.anchor)) {
      fail('unsupported', file, 'YAML aliases, anchors and explicit tags are unsupported');
    }
    if (isSeq(node)) return node.items.map(item => visit(item, depth + 1));
    if (isMap(node)) {
      // Check uniqueness with a hash table before converting to plain JSON data.
      const entries: Record<string, Json> = Object.create(null);
      for (const pair of node.items) {
        const key = visit(pair.key, depth + 1);
        if (typeof key !== 'string') fail('invalid', file, 'Expected a string key');
        if (Object.hasOwn(entries, key)) fail('invalid', file, 'Duplicate mapping key ' + JSON.stringify(key));
        entries[key] = visit(pair.value, depth + 1);
      }
      const sorted: Record<string, Json> = Object.create(null);
      for (const key of Object.keys(entries).sort()) sorted[key] = entries[key];
      return sorted;
    }
    if (isScalar(node)) {
      const scalar = node.value;
      if (scalar === null || typeof scalar === 'string' || typeof scalar === 'boolean') return scalar;
      if (typeof scalar === 'number' && Number.isFinite(scalar) &&
          (!Number.isInteger(scalar) || Number.isSafeInteger(scalar))) return scalar;
    }
    return fail('unsupported', file, 'Expected a JSON-compatible scalar in the supported numeric range');
  }

  return visit(doc.contents, 0);
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function uriPart(text: string, at: string) {
  try { return decodeURIComponent(text); } catch { return fail('reference', at, 'Invalid percent escape'); }
}

export class Documents {
  root: string;
  files = new Map<string, Source>();
  hashes = new Map<string, string>();
  references = new Map<string, string>();
  private bytes = 0;
  private nodes = 0;

  constructor(root: string) {
    this.root = realpathSync.native(root);
    if (!statSync(this.root).isDirectory()) fail('io', root, 'Expected a contract directory');
  }

  load(path: string): Source {
    if (!inside(this.root, path)) fail('reference', path, 'File is outside the contract root');
    const file = realpathSync.native(path);
    if (!inside(this.root, file)) fail('reference', path, 'File resolves outside the contract root');
    const cached = this.files.get(file);
    if (cached) return cached;
    const id = relative(this.root, file).split(sep).map(encodeURIComponent).join('/') + '#';
    const extension = extname(file).toLowerCase();
    if (!['.json', '.yaml', '.yml'].includes(extension)) fail('unsupported', id, 'Expected .json, .yaml or .yml');
    if (this.files.size >= limits.files) fail('limit', id, 'Document count limit exceeded');
    if (!statSync(file).isFile()) fail('io', id, 'Expected a regular file');
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    let text: string;
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) fail('io', id, 'Expected a regular file');
      if (stat.size > limits.fileBytes || this.bytes + stat.size > limits.totalBytes) {
        fail('limit', id, 'Contract byte limit exceeded');
      }
      // Bound the actual read as well as the earlier size check.
      const bytes = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const n = readSync(fd, bytes, length, bytes.length - length, null);
        if (!n) break;
        length += n;
      }
      if (length !== stat.size) fail('io', id, 'File changed during read');
      this.bytes += length;
      this.hashes.set(id.slice(0, -1), createHash('sha256').update(bytes.subarray(0, length)).digest('hex'));
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)); }
      catch { return fail('invalid', id, 'Invalid UTF-8'); }
    } finally { closeSync(fd); }
    const value = decode(text, id, extension === '.json', () => {
      if (++this.nodes > limits.nodes) fail('limit', id, 'Document node limit exceeded');
    });
    const result = { file, id, value };
    this.files.set(file, result);
    return result;
  }

  target(from: Source, ref: string): Source {
    const split = ref.indexOf('#');
    const path = uriPart(split < 0 ? ref : ref.slice(0, split), from.id);
    const fragment = uriPart(split < 0 ? '' : ref.slice(split + 1), from.id);
    if (/[:?\\\x00-\x1f]/.test(path) || path.startsWith('/')) {
      fail('reference', from.id, 'Only relative local file references are supported');
    }
    let target = this.load(path ? resolve(dirname(from.file), path) : from.file);
    if (fragment && !fragment.startsWith('/')) fail('reference', from.id, 'Expected a JSON Pointer fragment');
    for (const segment of fragment.split('/').slice(1)) {
      if (/~(?![01])/.test(segment)) fail('reference', from.id, 'Invalid JSON Pointer escape');
      const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
      const value = target.value;
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, key) ||
          (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) {
        fail('reference', from.id, 'Missing JSON Pointer target ' + ref);
      }
      target = child(target, key);
    }
    this.references.set(from.id, target.id);
    return target;
  }
}
