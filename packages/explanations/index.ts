import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import type { Finding } from '../engine/report.ts';
import { evidence } from './evidence.ts';
import { localGuidance } from './local.ts';
import { gemini, InvalidResponse, model, Overloaded, promptVersion, providerName, validate, type Provider } from './provider.ts';

type Guidance = NonNullable<ReturnType<typeof validate>>;
type Failure = 'missing-key' | 'budget' | 'timeout' | 'provider' | 'invalid-response' | 'unsupported';
export type Explanation = ReturnType<typeof localGuidance> & {fingerprint: string} & (
  | {status: 'available'; cached: boolean} & Guidance
  | {status: 'unavailable'; reason: Failure}
);

export function configuredProvider(envFile?: URL) {
  // Only the local CLI supplies a file. Never install its contents into process.env.
  let key = process.env.GEMINI_API_KEY;
  if (key === undefined && envFile) {
    try { key = parseEnv(readFileSync(envFile, 'utf8')).GEMINI_API_KEY; }
    catch { return undefined; } // Optional configuration must not change the verdict.
  }
  return key?.trim() ? gemini(key.trim()) : undefined;
}

// Bound the wait even if a replacement adapter fails to honor its abort signal.
async function request(provider: Provider, data: string, ms: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ms);
  try {
    const expired = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), {once:true});
    });
    return await Promise.race([expired, provider.generate(data, controller.signal)]);
  } finally { clearTimeout(timeout); }
}

// A batch is one local comparison or one repository's PR scan, including all
// monitored entries. Neither the cache nor the request budget crosses that boundary.
export async function explain(findings: readonly Finding[], provider: Provider | undefined, timeoutMs = 6000) {
  const metadata = {version:2, provider:provider?.name ?? providerName, model:provider?.model ?? model, promptVersion};
  const cache = new Map<string, Guidance>();
  const records: Explanation[] = [];
  const deadline = performance.now() + 15_000;
  let requests = 0;
  let stopped: Failure | undefined;
  for (const f of findings) {
    // Build the context afresh even on a cache hit. Only anonymous advice is shared.
    const local = {fingerprint:f.fingerprint, ...localGuidance(f)};
    const fallback = (reason: Failure) => {
      records.push({...local, status:'unavailable', reason});
    };
    if (!provider) { fallback('missing-key'); continue; }
    const bundle = evidence(f);
    if (!bundle) { fallback('unsupported'); continue; }
    const hash = createHash('sha256').update(JSON.stringify([metadata, bundle])).digest('hex');
    const cached = cache.get(hash);
    if (cached) {
      records.push({...local, status:'available', cached:true, ...cached});
      continue;
    }
    if (stopped) { fallback(stopped); continue; }
    const findingId = hash.slice(0, 16);
    const data = JSON.stringify({findingId, ...bundle});
    for (let attempt = 0; ; attempt++) {
      const ms = Math.min(timeoutMs, deadline - performance.now());
      if (requests >= 4 || ms < 1) { fallback('budget'); break; }
      requests++;
      try {
        const answer = validate(await request(provider, data, ms), findingId);
        if (!answer) throw new InvalidResponse();
        cache.set(hash, answer);
        records.push({...local, status:'available', cached:false, ...answer});
      } catch (error) {
        if (error instanceof Overloaded && !attempt && requests < 4 && deadline - performance.now() > 500) {
          await delay(500);
          continue;
        }
        // Never propagate an error body, key, prompt or exception into a report.
        stopped = error instanceof InvalidResponse ? 'invalid-response' :
          error instanceof DOMException && error.name === 'AbortError' ? 'timeout' : 'provider';
        fallback(stopped);
      }
      break;
    }
  }
  return {...metadata, requests, records};
}

export type Explanations = Awaited<ReturnType<typeof explain>>;
