import type { Binding, SDK, SDKSource } from '../../../packages/dependency-analysis/registration.ts';
import { githubSDK } from './contracts.ts';
import { github, immich } from './snapshots.ts';

// Reviewed against the five same-revision modules pinned in support.json.
// These describe imported exports, never individual API calls or labels.
// In linked mode the analyzer must derive the same identity from source.
export const adapters: Record<string,SDKSource[]> = {
  'peter-evans/create-pull-request':[
    {from:'src/github-helper.ts',module:'./octokit-client',export:'Octokit',kind:'constructor'}
  ],
  'actions/labeler':['add-labels','get-changed-files','get-changed-pull-requests','get-content'].map(file=>({
    from:'src/api/'+file+'.ts',module:'./types.js',export:'ClientType',kind:'type'
  })),
  'release-drafter/release-drafter':[
    {from:'packages/github-adapter/src/index.ts',module:'./utils/octokit.ts',export:'GitHubOctokit',kind:'type'}
  ],
  'changesets/action':[
    {from:'src/github.ts',module:'./octokit.ts',export:'Octokit',kind:'type'}
  ],
  'actions/dependency-review-action':[
    {from:'src/config.ts',module:'./utils',export:'octokitClient',kind:'factory'}
  ]
};

export function registrationFor(provider: string, repository: string, edition: string, operations: Binding[]) {
  const mapped = edition==='reviewed' || edition==='initial';
  const sparse = edition==='sparse';
  if (provider===github) {
    const sources: SDKSource[] = [...(githubSDK.sources ?? [])];
    if (!sparse) {
      sources.push({module:'@actions/github',export:'GitHub',kind:'constructor'},
        {module:'actions-toolkit',export:'Toolkit',kind:'type',member:'github'});
    }
    if (mapped) sources.push(...(adapters[repository] ?? []));
    const sdk = {...githubSDK,sources};
    return {bindings:operations,sdks:{github:sdk}};
  }
  if (repository===immich) return {bindings:operations};
  const request = !sparse && repository==='alangrainger/immich-public-proxy'
    ? {file:'shared/src/immich/client.ts',function:'request'} : undefined;
  return {bindings:operations.map(({operation,status})=>({
    operation,status,origin:'https://photos.example.invalid',request
  }))};
}
