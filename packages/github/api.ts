import { setTimeout as wait } from 'node:timers/promises';

export class ApiError extends Error {
  status: number;
  retryMs: number;
  constructor(status: number, retryMs = 0) {
    super(status === 0 ? 'GitHub request timed out or lost its response' : 'GitHub request failed (HTTP ' + status + ')');
    this.status = status;
    this.retryMs = retryMs;
  }
}

export const validSha = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s);
export const positive = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) > 0;
export function repository(name: string) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(name) ||
      name.split('/').some(part => part === '.' || part === '..')) throw new Error('Invalid repository name');
  return name;
}

async function readJson(response: Response) {
  const cap = 6 * 1024 * 1024;
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing GitHub response body');
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const {done,value} = await reader.read().catch(() => { throw new ApiError(0); });
    if (done) break;
    length += value.length;
    if (length > cap) {
      await reader.cancel();
      throw new Error('GitHub response exceeded the size limit');
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export class GitHub {
  prefix: string;
  private token: string;
  private fetcher: typeof fetch;
  private sleep: (ms: number) => Promise<unknown>;
  constructor(repo: string, token: string, fetcher = fetch, sleep: (ms: number) => Promise<unknown> = wait) {
    this.prefix = '/repos/' + repository(repo);
    this.token = token;
    this.fetcher = fetcher;
    this.sleep = sleep;
  }

  async retry<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await operation(); }
      catch (error) {
        if (!(error instanceof ApiError) || attempt >= 2) throw error;
        const transient = [0,408,429,500,502,503,504].includes(error.status) ||
          (error.status === 403 && error.retryMs > 0);
        const delay = Math.max(error.retryMs, 1000 * 2 ** attempt);
        if (!transient || delay > 30_000) throw error;
        await this.sleep(delay);
      }
    }
  }

  async request(path: string, method = 'GET', body?: unknown) {
    const url = new URL(path, 'https://api.github.com');
    if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith(this.prefix + '/')) {
      throw new Error('Invalid GitHub API path');
    }
    let response: Response;
    try {
      response = await this.fetcher(url, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: 'Bearer ' + this.token, Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2026-03-10', 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : {body: JSON.stringify(body)})
      });
    } catch { throw new ApiError(0); }
    if (!response.ok) {
      const after = Number(response.headers.get('retry-after')) * 1000;
      const reset = response.headers.get('x-ratelimit-remaining') === '0'
        ? Number(response.headers.get('x-ratelimit-reset')) * 1000 - Date.now() : 0;
      await response.body?.cancel();
      throw new ApiError(response.status, Math.max(0, after || 0, reset || 0));
    }
    return await readJson(response);
  }

  get(path: string) { return this.retry(() => this.request(this.prefix + path)); }
}
