import { basename } from 'node:path';
import { ContractError, loadSnapshot, type Contract, type Snapshot } from '../contracts/index.ts';
import { compareSchema, type Direction } from './schema.ts';
import { ComparisonLimit, inputRecord, pointer, Results } from './report.ts';

type Operation = Contract['operations'][number];
type Content = NonNullable<NonNullable<Operation['requestBody']>['content']>;
type Response = Operation['responses'][string];
const shape = (path: string) => path.replace(/\{[^{}]+\}/g,'{}');
const opKey = (op: Operation) => op.method + ' ' + shape(op.path);

function mediaMap(content: Content) {
  const media = new Map<string, Content[string]>();
  for (const [key,node] of Object.entries(content)) {
    const normalized = key.toLowerCase();
    if (!/^(?:\*\/\*|[a-z0-9!#$%&'+.^_\x60|~-]+\/(?:\*|[a-z0-9!#$%&'+.^_\x60|~-]+))$/.test(normalized) ||
        media.has(normalized)) return undefined;
    media.set(normalized,node);
  }
  return media;
}

function effectiveMedia(map: NonNullable<ReturnType<typeof mediaMap>>, key: string) {
  for (const candidate of [key,key.split('/')[0] + '/*','*/*']) {
    if (map.has(candidate)) return candidate;
  }
}

function matchStatus(map: Record<string,Response>, code: number) {
  return [String(code),Math.floor(code / 100) + 'XX','default'].find(key => Object.hasOwn(map,key));
}

function compareOperation(old: Contract, next: Contract, a: Operation, b: Operation, result: Results) {
  const op = a.method + ' ' + a.path;
  const find = (rule: string, loc: string, before: string | boolean | null, after: string | boolean | null,
                reason: string, review = false) =>
    result.finding(rule,op,loc,before,after,reason,review ? 'review' : 'breaking');
  const unknown = (at: string, reason: string) => result.diagnostic('unsupported-change',op,at,reason);
  let comparePathParameters = true;
  if (a.path !== b.path) {
    find('SDK001','/path',a.path,b.path,'Path placeholder names changed.',true);
    const bindings = (path: string) => {
      const names = [...path.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]);
      return names.map(n => names.indexOf(n)).join(',');
    };
    comparePathParameters = bindings(a.path) === bindings(b.path);
    if (!comparePathParameters) unknown('/path','Repeated placeholders bind different path positions.');
  }
  if (a.operationId !== b.operationId) find('SDK002','/operationId',a.operationId as string ?? null,
    b.operationId as string ?? null,'Generated clients may expose a different operation name.',true);

  const parameterKeys = (operation: Operation) => {
    const placeholders = [...operation.path.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]);
    return new Map(operation.parameters.map(p => {
      const name = p.in === 'header' ? p.name.toLowerCase() :
        p.in === 'path' ? String(placeholders.indexOf(p.name)) : p.name;
      return [p.in + ':' + name,p] as const;
    }));
  };
  const before = parameterKeys(a), after = parameterKeys(b);
  for (const key of new Set([...before.keys(),...after.keys()])) {
    result.charge();
    const x = before.get(key), y = after.get(key);
    const p = x ?? y!;
    if (p.in === 'path' && !comparePathParameters) continue;
    const at = pointer('/parameters',p.in,p.name);
    if (!y) {
      find('CG025',at,x!.name,null,'A documented request parameter was removed.',true);
      unknown(at,'Handling of requests that still send the removed parameter is unspecified.');
    } else if (!x) {
      if (y.required) find('CG003',at,null,y.name,'Existing requests can omit the new required parameter.');
    } else {
      if (!x.required && y.required) find('CG004',at,false,true,'An optional request parameter became required.');
      compareSchema(old,next,x.schema,y.schema,'request',op,pointer(at,'schema'),result);
    }
  }

  function media(oldContent: Content, newContent: Content, dir: Direction, loc: string) {
    const oldMap = mediaMap(oldContent), newMap = mediaMap(newContent);
    if (!oldMap || !newMap) return unknown(loc,'Unsupported or ambiguous media type syntax.');
    const seen = new Set<string>();
    for (const area of new Set([...oldMap.keys(),...newMap.keys()])) {
      result.charge();
      const x = effectiveMedia(oldMap,area), y = effectiveMedia(newMap,area);
      const pair = JSON.stringify([x,y]);
      if (seen.has(pair)) continue;
      seen.add(pair);
      const at = pointer(loc,area);
      if (x && !y && dir === 'request') find('CG019',at,x,null,'A previously accepted request media type was removed.');
      if (!x && y && dir === 'response') find('CG020',at,null,y,'A response media type is outside the old contract.');
      if (x && y) compareSchema(old,next,oldMap.get(x)!.schema ?? true,newMap.get(y)!.schema ?? true,
        dir,op,pointer(at,'schema'),result);
    }
  }
  if (!a.requestBody?.required && b.requestBody?.required) {
    find('CG005','/requestBody/required',Boolean(a.requestBody?.required),true,'Existing requests can omit the required body.');
  }
  media(a.requestBody?.content ?? {},b.requestBody?.content ?? {},'request','/requestBody/content');

  // Exact responses override a class range, which overrides default. Compare each
  // distinct effective pair once, including the uncovered part of a range.
  const codes = new Set([...Object.keys(a.responses),...Object.keys(b.responses)].filter(k => /^\d{3}$/.test(k)).map(Number));
  for (let start = 100; start < 600; start += 100) {
    let code = start;
    while (code < start + 100 && codes.has(code)) code++;
    if (code < start + 100) codes.add(code);
  }
  const groups = new Set<string>();
  for (const code of [...codes].sort((a,b) => a-b)) {
    const x = matchStatus(a.responses,code), y = matchStatus(b.responses,code);
    const pair = JSON.stringify([x,y]);
    if (groups.has(pair)) continue;
    groups.add(pair);
    const key = [x,y].find(k => k && /^\d{3}$/.test(k)) ?? [x,y].find(k => k && k !== 'default') ?? 'default';
    const at = pointer('/responses',key);
    if (!x && y) find('CG021',at,null,y,'The new API may return a status outside the old response coverage.');
    if (x && !y && code >= 200 && code < 300) {
      find('CG021',at,x,null,'A documented success response is no longer offered.',true);
    }
    if (!x || !y) continue;
    const oldContent = a.responses[x].content ?? {}, newContent = b.responses[y].content ?? {};
    if (Object.keys(oldContent).length && !Object.keys(newContent).length) {
      unknown(at,'The new response no longer describes a body for this status.');
    }
    media(oldContent,newContent,'response',pointer(at,'content'));
  }
}

export function compareContracts(old: Contract, next: Contract, result: Results) {
  result.coverage.oldOperations = old.operations.length;
  result.coverage.newOperations = next.operations.length;
  if (JSON.stringify(old.servers) !== JSON.stringify(next.servers)) {
    result.diagnostic('server-change','','/servers','Changed server URLs require deployment context.');
  }
  const paths = new Set(next.paths.map(shape));
  const operations = new Map(next.operations.map(op => [opKey(op),op]));
  try {
    for (const a of old.operations) {
      result.charge();
      const b = operations.get(opKey(a));
      if (!b) {
        const hasPath = paths.has(shape(a.path));
        result.finding(hasPath ? 'CG002' : 'CG001',a.method + ' ' + a.path,hasPath ? '/method' : '/path',
          hasPath ? a.method : a.path,null,hasPath ? 'The HTTP method was removed.' : 'The endpoint path was removed.');
      } else {
        result.coverage.matchedOperations++;
        compareOperation(old,next,a,b,result);
      }
    }
  } catch (error) {
    if (!(error instanceof ComparisonLimit)) throw error;
    result.diagnostic('comparison-limit','','',error.message);
  }
}

export async function compareFiles(oldFile: string, newFile: string, roots: { old?: string; new?: string } = {}) {
  const result = new Results();
  const [old,next] = await Promise.all([load('old',oldFile),load('new',newFile)]);
  async function load(side: 'old' | 'new', file: string): Promise<Snapshot | undefined> {
    try { return await loadSnapshot(file,{ root: roots[side] }); }
    catch (error) {
      const code = error instanceof ContractError ? error.code : 'internal';
      const state = code === 'unsupported' ? 'partial' : ['invalid','reference'].includes(code) ? 'invalid' : 'error';
      result.diagnostic(code,'',side,error instanceof Error ? error.message : String(error),state);
    }
  }
  result.coverage.oldOperations = old?.contract.operations.length ?? 0;
  result.coverage.newOperations = next?.contract.operations.length ?? 0;
  if (old && next) compareContracts(old.contract,next.contract,result);
  return result.report({ old: inputRecord(old,basename(oldFile)), new: inputRecord(next,basename(newFile)) });
}
