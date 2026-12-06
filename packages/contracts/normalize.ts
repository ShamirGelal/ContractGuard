import { child, Documents, fail, limits, type Json, type Source } from './input.ts';

type Obj = Record<string, Json>;
type SchemaNode = Obj & { type?: string; properties?: Record<string, string>; items?: string; required?: string[] };
type Media = Obj & { schema?: string };
type Parameter = Obj & { source: string; in: string; name: string; schema: string; required?: boolean };
type ResponseNode = Obj & { source: string; description: string; content?: Record<string, Media> };
type Body = Obj & { source: string; content: Record<string, Media>; required?: boolean };
type Operation = Obj & { source: string; method: string; path: string; parameters: Parameter[];
  responses: Record<string, ResponseNode>; requestBody?: Body };

function object(n: Source): Obj {
  if (n.value === null || typeof n.value !== 'object' || Array.isArray(n.value)) {
    fail('invalid', n.id, 'Expected an object');
  }
  return n.value;
}

function entries(n: Source): [string, Source][] {
  return Object.keys(object(n)).sort().map(k => [k, child(n, k)]);
}

function items(n: Source): Source[] {
  if (!Array.isArray(n.value)) fail('invalid', n.id, 'Expected an array');
  return n.value.map((_, i) => child(n, i));
}

function text(n: Source): string {
  if (typeof n.value !== 'string') fail('invalid', n.id, 'Expected a string');
  return n.value;
}

function fields(n: Source, allowed: string[], required: string[] = []) {
  const record = object(n);
  for (const key of required) {
    if (!Object.hasOwn(record, key)) fail('invalid', n.id, 'Missing required field ' + key);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key) && !key.startsWith('x-')) fail('unsupported', child(n, key).id, 'Unsupported field');
  }
}

function dictionary<T extends Json = Json>(): Record<string, T> { return Object.create(null); }

function names(n: Source, nonempty = false): string[] {
  const list = items(n).map(text);
  if (nonempty && !list.length) fail('invalid', n.id, 'Expected a nonempty array');
  if (new Set(list).size !== list.length) fail('invalid', n.id, 'Expected unique names');
  return list.sort();
}

function copyTyped(n: Source, out: Obj, keys: string[], type: 'string' | 'boolean' | 'number') {
  const obj = object(n);
  for (const key of keys) {
    if (!Object.hasOwn(obj, key)) continue;
    if (typeof obj[key] !== type) fail('invalid', child(n, key).id, 'Expected ' + type);
    out[key] = obj[key];
  }
}

function mapped<T extends Json>(n: Source, visit: (value: Source, key: string) => T): Record<string, T> {
  const out = dictionary<T>();
  for (const [key, value] of entries(n)) out[key] = visit(value, key);
  return out;
}

const methods = ['delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'trace'];
const schemaStrings = ['type', 'title', 'description', 'format', 'pattern'];
const schemaFlags = ['nullable', 'readOnly', 'writeOnly', 'deprecated', 'uniqueItems', 'exclusiveMaximum', 'exclusiveMinimum'];
const bounds = ['maxLength', 'minLength', 'maxItems', 'minItems', 'maxProperties', 'minProperties'];
const numeric = ['minimum', 'maximum', 'multipleOf', ...bounds];

export function normalize(docs: Documents, root: Source) {
  const schemas = dictionary<SchemaNode>();
  const operations: Operation[] = [];
  const operationIds = new Set<string>();
  const templates = new Set<string>();
  const paths: string[] = [];
  const components = dictionary();
  let work = 0;

  function budget(n: Source, depth: number, cost = 1) {
    work += cost;
    if (depth > limits.depth || work > limits.nodes) fail('limit', n.id, 'Normalization work limit exceeded');
  }

  function dereference(n: Source): Source {
    const seen = new Set<string>();
    while (Object.hasOwn(object(n), '$ref')) {
      if (seen.has(n.id)) fail('reference', n.id, 'Reference cycle has no concrete target');
      seen.add(n.id);
      budget(n, seen.size);
      if (Object.keys(object(n)).length !== 1) fail('unsupported', n.id, 'Reference siblings are unsupported');
      n = docs.target(n, text(child(n, '$ref')));
    }
    return n;
  }

  // Each edge is a source ID. Register before descending so recursive object schemas stay finite.
  function schema(input: Source, depth = 0): string {
    const n = dereference(input);
    if (Object.hasOwn(schemas, n.id)) return n.id;
    budget(n, depth);
    const out: SchemaNode = dictionary();
    schemas[n.id] = out;
    fields(n, [...schemaStrings, ...schemaFlags, ...numeric, 'required', 'enum', 'properties',
      'items', 'additionalProperties', 'example', 'default']);
    const s = object(n);
    copyTyped(n, out, schemaStrings, 'string');
    copyTyped(n, out, schemaFlags, 'boolean');
    copyTyped(n, out, numeric, 'number');
    if ('type' in s && !['array','boolean','integer','number','object','string'].includes(String(s.type))) {
      fail('invalid', n.id, 'Unknown OpenAPI 3.0 schema type');
    }
    if (s.type === 'array' && !('items' in s)) fail('invalid', n.id, 'An array schema requires items');
    if (s.readOnly === true && s.writeOnly === true) fail('invalid', n.id, 'readOnly and writeOnly conflict');
    if ('multipleOf' in s && Number(s.multipleOf) <= 0) fail('invalid', n.id, 'multipleOf must be positive');
    for (const key of bounds) {
      if (key in s && (!Number.isInteger(s[key]) || Number(s[key]) < 0)) fail('invalid', child(n, key).id, 'Expected a nonnegative integer');
    }
    if ('required' in s) out.required = names(child(n, 'required'), true);
    if ('enum' in s) {
      const values = items(child(n, 'enum')).map(x => x.value);
      if (values.some(v => v !== null && typeof v === 'object')) fail('unsupported', n.id, 'Structured enum values are unsupported');
      const sorted = values.map(v => JSON.stringify(v)).sort();
      if (!sorted.length || new Set(sorted).size !== sorted.length) fail('invalid', n.id, 'Expected a nonempty enum of distinct values');
      out.enum = sorted.map(v => JSON.parse(v));
    }
    if ('properties' in s) out.properties = mapped(child(n, 'properties'), v => schema(v, depth + 1));
    if ('items' in s) out.items = schema(child(n, 'items'), depth + 1);
    if ('additionalProperties' in s) {
      out.additionalProperties = typeof s.additionalProperties === 'boolean'
        ? s.additionalProperties : schema(child(n, 'additionalProperties'), depth + 1);
    }
    for (const key of ['example', 'default']) if (key in s) out[key] = s[key];
    return n.id;
  }

  function content(n: Source) {
    return mapped(n, (v, mediaType) => {
      if (!mediaType.trim()) fail('invalid', n.id, 'Expected a media type');
      fields(v, ['schema', 'example']);
      const out: Media = dictionary();
      if ('schema' in object(v)) out.schema = schema(child(v, 'schema'));
      if ('example' in object(v)) out.example = object(v).example;
      return out;
    });
  }

  function parameter(input: Source) {
    const n = dereference(input);
    fields(n, ['name', 'in', 'description', 'required', 'deprecated', 'schema'], ['name','in','schema']);
    const name = text(child(n, 'name'));
    const where = text(child(n, 'in'));
    if (!name || !['path','query','header','cookie'].includes(where)) fail('invalid', n.id, 'Invalid parameter name or location');
    if (where === 'header' && ['accept','content-type','authorization'].includes(name.toLowerCase())) {
      fail('unsupported', n.id, 'This reserved header has special OpenAPI semantics');
    }
    const out: Parameter = { source: n.id, in: where, name, schema: schema(child(n, 'schema')) };
    copyTyped(n, out, ['description'], 'string');
    copyTyped(n, out, ['required','deprecated'], 'boolean');
    if (where === 'path' && out.required !== true) fail('invalid', n.id, 'Path parameters must be required');
    return out;
  }

  function parameterMap(n: Source) {
    const result = new Map<string, Parameter>();
    for (const item of items(n)) {
      const p = parameter(item);
      const name = String(p.name);
      const key = String(p.in) + ':' + (p.in === 'header' ? name.toLowerCase() : name);
      if (result.has(key)) fail('invalid', n.id, 'Duplicate parameter ' + key);
      result.set(key, p);
    }
    return result;
  }

  function response(input: Source): ResponseNode {
    const n = dereference(input);
    fields(n, ['description','content'], ['description']);
    const out: ResponseNode = { source: n.id, description: text(child(n, 'description')) };
    if ('content' in object(n)) out.content = content(child(n, 'content'));
    return out;
  }

  function requestBody(input: Source): Body {
    const n = dereference(input);
    fields(n, ['description','required','content'], ['content']);
    const out: Body = { source: n.id, content: content(child(n, 'content')) };
    if (!Object.keys(out.content).length) fail('invalid', n.id, 'Request body content is empty');
    copyTyped(n, out, ['description'], 'string');
    copyTyped(n, out, ['required'], 'boolean');
    return out;
  }

  function operation(n: Source, method: string, path: string, inherited: Map<string, Parameter>) {
    budget(n, 0, inherited.size + 1);
    fields(n, ['operationId','summary','description','tags','deprecated','parameters','requestBody','responses'], ['responses']);
    const op: Operation = { source: n.id, method: method.toUpperCase(), path, parameters: [], responses: dictionary<ResponseNode>() };
    copyTyped(n, op, ['operationId','summary','description'], 'string');
    copyTyped(n, op, ['deprecated'], 'boolean');
    if (typeof op.operationId === 'string') {
      if (operationIds.has(op.operationId)) fail('invalid', n.id, 'Duplicate operationId ' + op.operationId);
      operationIds.add(op.operationId);
    }
    const obj = object(n);
    if ('tags' in obj) op.tags = items(child(n, 'tags')).map(text);
    const params = new Map(inherited);
    if ('parameters' in obj) for (const [key, p] of parameterMap(child(n, 'parameters'))) params.set(key, p);
    const pathNames = new Set([...path.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]));
    for (const p of params.values()) {
      if (p.in === 'path' && !pathNames.delete(String(p.name))) fail('invalid', n.id, 'Unexpected path parameter ' + p.name);
    }
    if (pathNames.size) fail('invalid', n.id, 'Missing path parameter ' + [...pathNames].join(', '));
    op.parameters = [...params.keys()].sort().map(key => params.get(key)!);
    if ('requestBody' in obj) op.requestBody = requestBody(child(n, 'requestBody'));
    for (const [status, v] of entries(child(n, 'responses'))) {
      if (status.startsWith('x-')) continue;
      if (!/^(default|[1-5](\d\d|XX))$/.test(status)) fail('invalid', v.id, 'Invalid response status');
      op.responses[status] = response(v);
    }
    if (!Object.keys(op.responses).length) fail('invalid', n.id, 'Expected at least one response');
    operations.push(op);
  }

  if (!Object.hasOwn(object(root), 'openapi')) fail('invalid', root.id, 'Missing OpenAPI version');
  const version = text(child(root, 'openapi'));
  if (!/^3\.0\.(0|[1-9]\d*)$/.test(version)) fail('unsupported', root.id, 'Expected OpenAPI 3.0.x, received ' + version);
  fields(root, ['openapi','info','paths','components','servers'], ['openapi','info','paths']);
  const servers = 'servers' in object(root) ? items(child(root, 'servers')).map(server => {
    fields(server, ['url','description'], ['url']);
    if ('description' in object(server)) text(child(server, 'description'));
    const url = text(child(server, 'url'));
    if (/[{}]/.test(url)) fail('unsupported', server.id, 'Server URL variables are unsupported');
    if (!url || /\s/.test(url) || !URL.canParse(url, 'https://example.invalid/')) {
      fail('invalid', server.id, 'Expected a literal server URL');
    }
    return url;
  }) : [];
  const info = child(root, 'info');
  fields(info, ['title','version','description'], ['title','version']);
  const metadata = dictionary();
  copyTyped(info, metadata, ['title','version','description'], 'string');

  if ('components' in object(root)) {
    const c = child(root, 'components');
    fields(c, ['schemas','parameters','requestBodies','responses']);
    const handlers = { schemas: schema, parameters: parameter, requestBodies: requestBody, responses: response };
    for (const group of Object.keys(handlers) as (keyof typeof handlers)[]) {
      if (group in object(c)) components[group] = mapped(child(c, group), (v, name) => {
        if (!/^[A-Za-z0-9._-]+$/.test(name)) fail('invalid', v.id, 'Invalid component name');
        return handlers[group](v);
      });
    }
  }
  for (const [path, entry] of entries(child(root, 'paths'))) {
    if (path.startsWith('x-')) continue;
    if (!path.startsWith('/') || /[?#]/.test(path) || /[{}]/.test(path.replace(/\{[^/{}]+\}/g, ''))) {
      fail('invalid', entry.id, 'Invalid path template');
    }
    const template = path.replace(/\{[^{}]+\}/g, '{}');
    if (templates.has(template)) fail('invalid', entry.id, 'Equivalent path template already exists');
    templates.add(template);
    paths.push(path);
    const n = dereference(entry);
    fields(n, [...methods,'parameters','summary','description']);
    const pathItem = object(n);
    for (const key of ['summary','description']) if (key in pathItem) text(child(n, key));
    const inherited = 'parameters' in pathItem ? parameterMap(child(n, 'parameters')) : new Map<string, Parameter>();
    for (const method of methods) if (method in pathItem) operation(child(n, method), method, path, inherited);
  }
  return {
    openapi: version, info: metadata, servers: servers.length ? servers : ['/'], paths, operations, components,
    schemas: Object.fromEntries(Object.keys(schemas).sort().map(k => [k, schemas[k]])),
    references: Object.fromEntries([...docs.references.keys()].sort().map(k => [k, docs.references.get(k)!]))
  };
}
