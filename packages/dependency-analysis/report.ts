import type { site } from './program.ts';
export type Site = ReturnType<typeof site>;
export type Gap = {
  reason: 'unmapped-operation' | 'unsupported-location' | 'dynamic-url' | 'dynamic-method' |
    'ambiguous-binding' | 'missing-import' | 'unresolved-symbol' | 'dynamic-key' | 'any' |
    'unsupported-flow' | 'mutable' | 'syntax' | 'trace-limit' | 'unsupported-import';
  at?: Site;
  fingerprint?: string;
};

export type Conflict = {
  at: Site; test: string; rejects: string; arithmetic?: Site;
};

export type TraceStep = Site & {
  action: 'decode' | 'unwrap' | 'argument' | 'parameter' | 'return' | 'then' | 'tuple' | 'alias' | 'read';
};

export type Match = Site & {
  fingerprint: string;
  operation: string;
  property: string[];
  symbol: string;
  snippet: string;
  category: 'guard-conflict' | 'field-read' | 'operation-call';
  via: 'fetch' | 'generated-client' | 'generated-model' | 'sdk-instance' | 'pagination' | 'request-wrapper';
  source: Site;
  trace?: TraceStep[];
  conditional?: true;
  alternativeSources?: Site[];
  conflict?: Conflict;
};

export type Consumer = {
  repository: string;
  revision?: string;
  files: number;
  matches: Match[];
  unresolved: Gap[];
  error?: string;
};

export type Impact = {
  version: 1;
  status: 'analyzed' | 'partial' | 'unavailable' | 'not-applicable';
  consumers: Consumer[];
  error?: string;
};

export function unavailable(error: string): Impact {
  return {version:1,status:'unavailable',consumers:[],error};
}

export function limitsFor(result: Impact) {
  return result.status === 'unavailable'
    ? 'Consumer analysis was unavailable. Live traffic was not analyzed.'
    : 'Only registered source patterns were checked. Live traffic was not analyzed.';
}
