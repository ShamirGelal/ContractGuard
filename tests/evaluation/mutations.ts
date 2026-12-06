import type { Json } from '../../packages/contracts/input.ts';
export type Edit = ['remove', string] | ['add' | 'replace', string, Json];

// The corpus uses a strict subset of JSON Patch. A stale or mistyped edit must fail before measurement.
export function mutate(original: Json, edits: Edit[]): Json {
  const root = structuredClone(original);
  for (const [op, pointer, value] of edits) {
    if (!pointer.startsWith('/') || /~(?![01])/.test(pointer)) throw new Error('Invalid edit pointer: ' + pointer);
    const parts = pointer.slice(1).split('/').map(k => k.replaceAll('~1','/').replaceAll('~0','~'));
    const key = parts.pop()!;
    let parent = root;
    for (const part of parts) {
      if (!parent || typeof parent !== 'object' || !Object.hasOwn(parent, part)) throw new Error('Missing parent: ' + pointer);
      parent = (parent as Record<string,Json>)[part];
    }
    if (!parent || typeof parent !== 'object') throw new Error('Expected a container: ' + pointer);
    if (!['add','replace','remove'].includes(op) || (op !== 'remove' && value === undefined)) throw new Error('Invalid edit: ' + pointer);
    if (Array.isArray(parent)) {
      const index = key === '-' && op === 'add' ? parent.length : /^(0|[1-9]\d*)$/.test(key) ? Number(key) : -1;
      if (index < 0 || index > parent.length || (op !== 'add' && index === parent.length)) throw new Error('Invalid index: ' + pointer);
      if (op === 'remove') parent.splice(index,1);
      else if (op === 'add') parent.splice(index,0,structuredClone(value!));
      else parent[index] = structuredClone(value!);
    } else {
      if (Object.hasOwn(parent,key) === (op === 'add')) throw new Error('Edit precondition failed: ' + pointer);
      if (op === 'remove') delete parent[key];
      else Object.defineProperty(parent,key,{value: structuredClone(value!), writable:true, enumerable:true, configurable:true});
    }
  }
  return root;
}
