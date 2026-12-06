import { createHash } from 'node:crypto';
import { GitHub, positive, validSha } from './api.ts';
import type { Config } from './snapshot.ts';

export const name = 'ContractGuard / compatibility';
export type Target = {
  repository: string; repositoryId: number; pull: number; headRepositoryId: number;
  base: string; head: string; workflow: string; policy: Config;
};
export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export async function currentTarget(api: GitHub, repo: string, repoId: number, pull: number, workflow: string, policy: Config) {
  if (!positive(repoId) || !positive(pull) || !validSha(workflow)) throw new Error('Invalid workflow identity');
  const pr = await api.get('/pulls/' + pull);
  if (pr.number !== pull || pr.base?.repo?.id !== repoId || pr.base.repo.full_name.toLowerCase() !== repo.toLowerCase()) {
    throw new Error('GitHub returned a different pull request');
  }
  if (pr.state !== 'open' || pr.base.ref !== 'main' || pr.base.sha !== workflow) return null;
  if (!positive(pr.head?.repo?.id) || !validSha(pr.head.sha)) throw new Error('Missing pull request head identity');
  return {repository: repo, repositoryId: repoId, pull, headRepositoryId: pr.head.repo.id as number,
    base: pr.base.sha as string, head: pr.head.sha as string, workflow, policy} satisfies Target;
}

function owns(check: any, target: Target) {
  return positive(check?.id) && check.app?.slug === 'github-actions' && check.name === name &&
    check.external_id === digest(target) && check.head_sha === target.head;
}

export async function beginCheck(api: GitHub, target: Target, details: string) {
  // Reconcile before every POST, including after a lost create response.
  return api.retry(async () => {
    for (let page = 1; page <= 10; page++) {
      const list = await api.request(api.prefix + '/commits/' + target.head + '/check-runs?filter=all&per_page=100&check_name=' +
        encodeURIComponent(name) + '&page=' + page);
      if (!Array.isArray(list.check_runs)) throw new Error('Invalid check list');
      const existing = list.check_runs.find((check: any) => owns(check, target));
      if (existing) return existing.id as number;
      if (list.check_runs.length < 100) break;
      if (page === 10) throw new Error('Check history exceeded the lookup limit');
    }
    const created = await api.request(api.prefix + '/check-runs', 'POST', {
      name, head_sha: target.head, external_id: digest(target), status: 'in_progress', details_url: details
    });
    if (!owns(created, target)) throw new Error('GitHub returned an unexpected check');
    return created.id as number;
  });
}

export type Publication = {conclusion: 'success'|'failure'|'cancelled'; title: string; summary: string};
export async function finishCheck(api: GitHub, id: number, target: Target, latest: () => Promise<Target|null>,
                                  result: Publication, details: string) {
  if (!positive(id)) throw new Error('Invalid check ID');
  const path = '/check-runs/' + id;
  return api.retry(async () => {
    const check = await api.request(api.prefix + path);
    if (!owns(check, target) || check.id !== id) throw new Error('Check ownership or revision differs');
    const current = await latest();
    const output: Publication = current && digest(current) === digest(target) ? result : {
      conclusion:'cancelled', title:'Superseded', summary:'This pull request closed or its base or head revision changed.'
    };
    if (check.status === 'completed' && check.conclusion === output.conclusion &&
        check.output?.title === output.title && check.output?.summary === output.summary) return output.conclusion;
    const saved = await api.request(api.prefix + path, 'PATCH', {status:'completed', conclusion:output.conclusion,
      details_url:details, output:{title:output.title, summary:output.summary}});
    if (!owns(saved, target) || saved.id !== id || saved.status !== 'completed' || saved.conclusion !== output.conclusion) {
      throw new Error('GitHub did not confirm check publication');
    }
    return output.conclusion;
  });
}
