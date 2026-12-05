import type { Contract } from '../contracts/index.ts';
import type { Json } from '../contracts/input.ts';
import { ComparisonLimit, pointer, Results } from './report.ts';

export type Direction = 'request' | 'response';
type Id = string | boolean; // true accepts any JSON value, false forbids an object key.
type Schema = Contract['schemas'][string];
type Parent = { id: Id; key: string | number };
const kinds = ['null','boolean','integer','fraction','string','object','array'];
const probes: Json[] = [null, false, true, 0, 1, -1, 0.5, '', 'x', [], {}];
const otherAssertions = ['pattern','format','minimum','maximum','exclusiveMinimum','exclusiveMaximum',
  'multipleOf','minLength','maxLength','minItems','maxItems','uniqueItems','minProperties','maxProperties'];

function kind(v: Json): string {
  if (v === null) return 'null';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'fraction';
  return Array.isArray(v) ? 'array' : typeof v;
}

class Graph {
  contract: Contract;
  direction: Direction;
  result: Results;
  constructor(contract: Contract, direction: Direction, result: Results) {
    this.contract = contract;
    this.direction = direction;
    this.result = result;
  }
  node(id: Id): Schema { return typeof id === 'string' ? this.contract.schemas[id] : {}; }
  types(id: Id) {
    if (id === false) return [];
    const s = this.node(id);
    if (!s.type) return kinds;
    const set = s.type === 'number' ? ['integer','fraction'] : [s.type];
    return s.nullable === true ? [...set,'null'] : set;
  }
  extra(id: Id): Id { return (this.node(id).additionalProperties ?? true) as Id; }
  property(id: Id, key: string): Id {
    const props = this.node(id).properties ?? {};
    if (!Object.hasOwn(props, key)) return this.extra(id);
    const p = this.node(props[key]);
    if (p[this.direction === 'request' ? 'readOnly' : 'writeOnly'] === true) return this.extra(id);
    return props[key];
  }
  required(id: Id) {
    const s = this.node(id);
    return (s.required ?? []).filter(key => {
      if (!Object.hasOwn(s.properties ?? {}, key)) return true;
      return this.node(s.properties![key])[this.direction === 'request' ? 'readOnly' : 'writeOnly'] !== true;
    });
  }
  // This check is only used to establish a counterexample. An opaque constraint can
  // prevent a proof, in which case the caller records an incomplete comparison.
  permits(id: Id, v: Json, depth = 0): boolean {
    this.result.charge();
    if (depth > 96) throw new ComparisonLimit('Schema witness depth limit reached');
    if (!this.types(id).includes(kind(v))) return false;
    const s = this.node(id);
    if (Array.isArray(s.enum)) {
      this.result.charge(s.enum.length);
      if (!s.enum.includes(v)) return false;
    }
    if (v === null) return true;
    if (s.format !== undefined) return false;
    if (typeof v === 'number') {
      if (s.multipleOf !== undefined) return false;
      if (typeof s.minimum === 'number' && (v < s.minimum || (v === s.minimum && s.exclusiveMinimum))) return false;
      if (typeof s.maximum === 'number' && (v > s.maximum || (v === s.maximum && s.exclusiveMaximum))) return false;
    }
    if (typeof v === 'string') return s.pattern === undefined &&
      [...v].length >= Number(s.minLength ?? 0) && [...v].length <= Number(s.maxLength ?? Infinity);
    if (Array.isArray(v)) return v.length >= Number(s.minItems ?? 0) && v.length <= Number(s.maxItems ?? Infinity) &&
      (!s.uniqueItems || v.length <= 1) && v.every(x => this.permits(s.items ?? true, x, depth + 1));
    if (typeof v === 'object') {
      const keys = Object.keys(v);
      return keys.length >= Number(s.minProperties ?? 0) && keys.length <= Number(s.maxProperties ?? Infinity) &&
        this.required(id).every(k => Object.hasOwn(v, k)) &&
        keys.every(k => this.permits(this.property(id,k), v[k], depth + 1));
    }
    return true;
  }

  sample(id: Id, seen = new Set<Id>()): Json | undefined {
    this.result.charge();
    const s = this.node(id);
    for (const v of [...(Array.isArray(s.enum) ? s.enum : []), ...probes, s.minimum, s.maximum]) {
      if (v !== undefined && this.permits(id,v)) return v;
    }
    if (seen.has(id) || !this.types(id).includes('object')) return undefined;
    if (seen.size >= 96) throw new ComparisonLimit('Schema witness depth limit reached');
    return this.object(id, new Set(seen).add(id));
  }
  object(id: Id, seen: Set<Id>, key?: string, value?: Json): Json | undefined {
    const obj: Record<string,Json> = Object.create(null);
    if (key !== undefined && value !== undefined) obj[key] = value;
    for (const k of this.required(id)) {
      if (Object.hasOwn(obj,k)) continue;
      const v = this.sample(this.property(id,k), seen);
      if (v === undefined) return undefined;
      obj[k] = v;
    }
    return this.permits(id,obj) ? obj : undefined;
  }
  reachable(value: Json, parents: Parent[]) {
    let v: Json | undefined = value;
    for (let i = parents.length - 1; i >= 0; i--) {
      const { id, key } = parents[i];
      v = typeof key === 'number' ? [v] : this.object(id, new Set([id]), key, v);
      if (v === undefined || !this.permits(id,v)) return false;
    }
    return true;
  }
}

export function compareSchema(old: Contract, next: Contract, oldId: Id, newId: Id, direction: Direction,
                              op: string, location: string, result: Results) {
  // Offered values must be a subset of accepted values. Requests flow old -> new.
  const request = direction === 'request';
  const offered = new Graph(request ? old : next, direction, result);
  const accepted = new Graph(request ? next : old, direction, result);
  const active = new Set<string>();
  function visit(a: Id, b: Id, at: string, parents: Parent[]) {
    result.charge();
    if (parents.length > 96) throw new ComparisonLimit('Schema comparison depth limit reached');
    if (a === false || b === true) return;
    const pair = JSON.stringify([a,b]);
    if (active.has(pair)) return;
    active.add(pair);
    result.coverage.schemaPairs++;
    try {
      const s = offered.node(a), t = accepted.node(b);
      const types = offered.types(a), allowed = accepted.types(b);
      function issue(rule: string, loc: string, from: Json, to: Json, reason: string,
                     candidates: (Json | undefined)[]) {
        if (candidates.some(v => v !== undefined && offered.permits(a,v) && offered.reachable(v,parents))) {
          const fromId = typeof a === 'string' ? a : null;
          const toId = typeof b === 'string' ? b : null;
          result.finding(rule,op,loc,request ? from : to,request ? to : from,reason,'breaking',
            {old: request ? fromId : toId, new: request ? toId : fromId});
        } else {
          result.diagnostic('schema-proof',op,loc,'Could not establish a reachable value for this change. ' + reason);
        }
      }
      const opaque = otherAssertions.filter(k => s[k] !== t[k]);
      if (opaque.length) result.diagnostic('schema-constraint',op,at,'Changed constraints require review: ' + opaque.join(', '));
      const finite = Array.isArray(s.enum) ? s.enum.filter(v => types.includes(kind(v)))
        : types.some(k => k !== 'null' && k !== 'boolean') ? undefined : [null,false,true].filter(v => types.includes(kind(v)));
      if (finite?.length === 0) return;
      const lost = finite ? [...new Set(finite.map(kind))].filter(k => !allowed.includes(k))
        : types.filter(k => !allowed.includes(k));
      if (lost.length) {
        const onlyNull = lost.every(k => k === 'null');
        const rule = onlyNull ? (request ? 'CG011' : 'CG016') : (request ? 'CG008' : 'CG014');
        const evidence = (node: Schema, id: Id) => id === false ? false :
          { type: node.type ?? 'any', ...(node.nullable === true ? { nullable: true } : {}) };
        const values = finite ?? [...probes, offered.sample(a), s.minimum, s.maximum];
        issue(rule,at,evidence(s,a),evidence(t,b),
          (request ? 'The new request schema excludes previously allowed values' : 'The new response permits values outside the old schema') +
          ' (' + lost.join(' or ') + ').',
          values.filter(v => v !== undefined && lost.includes(kind(v))));
      }
      if (Array.isArray(t.enum)) {
        const targetValues = new Set(t.enum);
        const values = finite ?? [...probes, '__contractguard__', t.enum.length + 1, offered.sample(a)];
        const excluded = values.filter(v => v !== undefined && allowed.includes(kind(v)) && !targetValues.has(v));
        if (excluded.length || (!finite && types.some(k => allowed.includes(k)))) {
          issue(request ? 'CG009' : 'CG015',at, s.enum ?? null,t.enum,
            'The receiving enum excludes a value allowed by the sending contract.', excluded);
        }
      }
      if (finite || b === false) return;
      if (types.includes('array') && allowed.includes('array')) {
        visit(s.items ?? true,t.items ?? true,pointer(at,'items'),[...parents,{id:a,key:0}]);
      }
      if (!types.includes('object') || !allowed.includes('object')) return;
      const sr = new Set(offered.required(a)), tr = new Set(accepted.required(b));
      const sp = s.properties ?? {}, tp = t.properties ?? {};
      const keys = new Set([...Object.keys(sp),...Object.keys(tp),...sr,...tr]);
      for (const key of [...keys].sort()) {
        result.charge();
        const loc = pointer(at,'properties',key);
        const from = offered.property(a,key), to = accepted.property(b,key);
        if (!request && Object.hasOwn(tp,key) && !Object.hasOwn(sp,key) && !tr.has(key) &&
            accepted.node(tp[key]).writeOnly !== true) {
          result.finding('CG025',op,loc,key,null,'An optional response property is no longer documented.','review');
        }
        if (tr.has(key) && !sr.has(key)) {
          const value = offered.object(a,new Set([a]));
          const rule = request ? (Object.hasOwn(sp,key) ? 'CG007' : 'CG006') :
            (Object.hasOwn(sp,key) ? 'CG013' : 'CG012');
          issue(rule,loc,{required:false},{required:true},'A required property can be absent from the payload.',
            [value && typeof value === 'object' && !Object.hasOwn(value,key) ? value : undefined]);
          if (!Object.hasOwn(sp,key) || !Object.hasOwn(tp,key)) continue;
        }
        if (from !== false && to === false) {
          const value = offered.sample(from);
          issue('CG023',loc,{allowed:true},{allowed:false},'The receiving object forbids this property.',
            [value === undefined ? undefined : offered.object(a,new Set([a]),key,value)]);
        } else {
          visit(from,to,loc,[...parents,{ id:a,key }]);
        }
      }
      const from = offered.extra(a), to = accepted.extra(b);
      let key = 'additionalProperty';
      while (keys.has(key)) key += '_';
      if (from !== false && to === false) {
        const v = offered.sample(from);
        issue('CG023',pointer(at,'additionalProperties'),true,false,'The receiving object forbids additional properties.',
          [v === undefined ? undefined : offered.object(a,new Set([a]),key,v)]);
      } else {
        visit(from,to,pointer(at,'additionalProperties'),[...parents,{id:a,key}]);
      }
    } finally { active.delete(pair); }
  }
  visit(request ? oldId : newId,request ? newId : oldId,location,[]);
}
