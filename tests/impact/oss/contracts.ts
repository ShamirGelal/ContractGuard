import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { compareFiles } from '../../../packages/engine/compare.ts';
import type { Finding } from '../../../packages/engine/report.ts';
import type { Binding, SDK } from '../../../packages/dependency-analysis/registration.ts';
import { contract, github, immich } from './snapshots.ts';

// Registration is independent of the expected source coordinates. Every
// consumer for the same provider is scanned against the same operation list.
const selections: Record<string,string[]> = {
  [github]: `git/create-blob git/create-commit git/create-ref git/create-tree git/delete-ref
    git/get-commit git/get-ref git/update-ref issues/add-assignees issues/add-labels
    issues/create-comment issues/get-comment issues/list-comments issues/list-events
    issues/list-for-repo issues/list-labels-on-issue issues/remove-label issues/update
    issues/update-comment pulls/create pulls/get pulls/list pulls/list-files pulls/request-reviewers
    pulls/update rate-limit/get reactions/create-for-issue-comment reactions/delete-for-issue-comment
    reactions/list-for-issue-comment repos/compare-commits repos/create-release repos/delete-release
    repos/delete-release-asset repos/generate-release-notes repos/get repos/get-content
    repos/get-hash-algorithm repos/get-release repos/get-release-by-tag repos/list-commits
    repos/list-release-assets repos/list-releases repos/update-release repos/update-release-asset
    users/get-authenticated`.split(/\s+/),
  [immich]: `addAssetsToAlbum addAssetsToAlbums checkBulkUpload createAlbum getAboutInfo
    getActivities getActivityStatistics getAdminConfig getAdminConfigDefaults getAdminConfigFields
    getAdminStorageTemplateOptions getAlbumInfo getAlbumMapMarkers getAlbumStatistics getAllAlbums
    getAllPeople getAssetEdits getAssetInfo getAssetOcr getAssetStatistics getAssetsByCity
    getExploreData getMyCalendarHeatmap getMyPreferences getMyUser getPerson getPersonStatistics
    getSearchSuggestions getServerConfig getServerFeatures getServerStatistics getServerVersion
    getStorage getSupportedMediaTypes getUser getUsersForPeople getVersionHistory previewStorageTemplate
    searchAssets searchLargeAssets searchPerson searchPlaces searchSmart searchUsers updateAdminConfig`.split(/\s+/)
};

// One mutation per field. Only the old field type and requiredness come
// from the verified upstream schema. The changes are hypothetical.
const changes: Record<string,Record<string,string>> = {
  'getAlbumInfo': {id:'CG014',albumName:'CG012'},
  'getPerson': {id:'CG013',isFavorite:'CG016'},
  'getMyUser': {email:'CG016'},
  'getServerVersion': {major:'CG014',minor:'CG012',patch:'CG013'},
  'getAssetStatistics': {images:'CG013',videos:'CG014',total:'CG016'},
  'checkBulkUpload': {results:'CG013'},
  'getSupportedMediaTypes': {image:'CG012',video:'CG013'},
  'repos/get': {default_branch:'CG014'},
  'repos/get-hash-algorithm': {hash_algorithm:'CG012'},
  'pulls/create': {number:'CG014',html_url:'CG012',node_id:'CG013',draft:'CG016'},
  'pulls/update': {number:'CG016',html_url:'CG013',node_id:'CG014',draft:'CG014'},
  'pulls/get': {title:'CG012'},
  'git/create-blob': {sha:'CG014'},
  'git/create-tree': {sha:'CG012'},
  'git/create-commit': {sha:'CG013'},
  'git/get-commit': {sha:'CG016'},
  'issues/create-comment': {id:'CG014'},
  'issues/get-comment': {body:'CG016'}
};
type ResponseShape = {type:string; required:string[]; properties:Record<string,unknown>};
type Param = {name:string; in:string; required:boolean; schema:{type:string}};
type ApiOperation = { parameters:Param[]; responses:Record<string,unknown> };
type Routes = Record<string,Record<string,ApiOperation>>;
type Expected = {id:string; operation:string; rule:string; location:string; field?:string};
export type Challenge = {bindings:Binding[]; findings:Finding[]; expected:Map<string,Expected>};

function stub(path: string, status='200', schema?: ResponseShape): ApiOperation {
  const parameters = Array.from(path.matchAll(/\{([^{}]+)\}/g),m=>({
    name:m[1],in:'path',required:true,schema:{type:'string'}
  }));
  const content = schema && {'application/json':{
    schema:{...schema,required:schema.required.length ? schema.required : undefined}
  }};
  return {parameters,responses:{[status]:{description:'Projected response',content}}};
}

async function compare(dir: string, name: string, old: Routes, next: Routes, expected: Expected[]) {
  const paths = [join(dir,name+'-old.json'),join(dir,name+'-new.json')];
  await Promise.all([old,next].map((routes,i)=>writeFile(paths[i],JSON.stringify({
    openapi:'3.0.3',info:{title:name,version:String(i+1)},paths:routes
  }),{flag:'wx'})));
  const report = await compareFiles(paths[0],paths[1]);
  assert.equal(report.analysis,'complete',JSON.stringify(report.diagnostics.slice(0,2)));
  assert.equal(report.exitCode,1);
  assert.equal(report.findings.length,expected.length,'Unexpected mutation count in '+name);
  const pairs = new Map<string,Expected>();
  for (const e of expected) {
    const f = report.findings.find(f => f.operation === e.operation && f.ruleId === e.rule && f.location === e.location);
    assert.ok(f && f.classification === 'breaking','Missing finding '+JSON.stringify(e));
    pairs.set(f.fingerprint,e);
  }
  assert.equal(pairs.size,expected.length);
  return {findings:report.findings,expected:pairs};
}

export const githubSDK: SDK = {
  protocol:'octokit',
  sources:[
    {module:'@actions/github',export:'getOctokit',kind:'factory'},
    {module:'@actions/github/lib/utils',export:'GitHub',kind:'constructor'},
    {module:'@octokit/core',export:'Octokit',kind:'constructor'},
    {module:'@octokit/rest',export:'Octokit',kind:'constructor'},
    {module:'octokit',export:'Octokit',kind:'constructor'}
  ]
};

function githubMethod(id: string) {
  // Octokit's route name differs from the OpenAPI operation ID on this endpoint.
  if (id === 'repos/compare-commits') return 'rest.repos.compareCommitsWithBasehead';
  return 'rest.'+id.replace('/','.').replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
}

export async function challenges(dir: string, provider: string, edition: string): Promise<Challenge> {
  const spec = await contract(provider);
  const selected = new Set(selections[provider]);
  const fields = {...changes};
  if (edition === 'holdout' || edition === 'validation') {
    assert.equal(provider,github);
    for (const id of ['issues/delete-comment','issues/create','issues/get']) selected.add(id);
    fields['issues/create-comment'] = {id:'CG014',node_id:'CG012'};
    fields['issues/create'] = {number:'CG016'};
    fields['issues/get'] = {title:'CG012',labels:'CG013',created_at:'CG014'};
  }
  if (edition === 'validation') {
    for (const id of [
      'orgs/get','repos/list-pull-requests-associated-with-commit','repos/create-dispatch-event',
      'reactions/create-for-commit-comment','reactions/delete-for-commit-comment','reactions/list-for-commit-comment',
      'repos/create-commit-comment','repos/get-commit-comment','repos/update-commit-comment','search/issues-and-pull-requests'
    ]) selected.add(id);
    fields['issues/get'] = {...fields['issues/get'],id:'CG014',url:'CG012'};
    fields['pulls/get'] = {...fields['pulls/get'],id:'CG014'};
    fields['issues/create'] = {...fields['issues/create'],title:'CG012',html_url:'CG013'};
    fields['issues/create-comment'] = {...fields['issues/create-comment'],body:'CG016',html_url:'CG012'};
    fields['issues/update-comment'] = {id:'CG014',body:'CG016',html_url:'CG012'};
    fields['repos/create-commit-comment'] = {id:'CG014'};
    fields['repos/get-commit-comment'] = {body:'CG016'};
  }
  if (edition !== 'initial' && provider===immich) selected.add('deleteAlbum');
  const calls: Routes = {}, changed: Routes = {}, reads: Routes = {}, mutated: Routes = {};
  const bindings: Binding[] = [], callChecks: Expected[] = [], fieldChecks: Expected[] = [];
  const providerName = provider===github?'github':'immich';
  for (const [path,methods] of Object.entries(spec.paths as Record<string,Record<string,any>>)) {
    const verbs = Object.keys(methods).filter(k=>methods[k]?.operationId);
    const targets = verbs.filter(k=>selected.has(methods[k].operationId));
    if (!targets.length) continue;
    const untouched = verbs.find(k=>!targets.includes(k));
    calls[path] = {};
    if (untouched) {
      calls[path][untouched] = stub(path);
      changed[path] = {[untouched]:stub(path)};
    }
    for (const verb of targets) {
      const {operationId:id,responses} = methods[verb];
      const operation = verb.toUpperCase()+' '+path;
      const binding: Binding = provider===immich ? {operation,client:{module:'@immich/sdk',export:id}}
        : {operation,origin:'https://api.github.com',sdk:{name:'github',method:githubMethod(id)}};
      bindings.push(binding);
      calls[path][verb] = stub(path);
      if (verbs.length===1) callChecks.push({id,operation,rule:'CG001',location:'/path'});
      else if (untouched) callChecks.push({id,operation,rule:'CG002',location:'/method'});
      else {
        const param = {name:'cg_required',in:'query',required:true,schema:{type:'string'}};
        const added = stub(path);
        added.parameters.push(param);
        (changed[path] ??= {})[verb] = added;
        callChecks.push({id,operation,rule:'CG003',location:'/parameters/query/cg_required'});
      }
      if (!Object.hasOwn(fields,id)) continue;
      const status = Object.keys(responses).find(k=>/^2\d\d$/.test(k))!;
      const ref = responses[status].content['application/json'].schema.$ref;
      assert.match(ref,/^#\/components\/schemas\/[\w-]+$/);
      const model = ref.split('/').at(-1);
      const original = spec.components.schemas[model];
      binding.status = status;
      if (id==='getAlbumInfo' || id==='getPerson') binding.model={module:'@immich/sdk',export:model};
      const before: ResponseShape = {type:'object',required:[],properties:{}};
      const after = structuredClone(before);
      for (const [field,rule] of Object.entries(fields[id])) {
        const source = original.properties[field];
        assert.ok(['string','integer','boolean','array'].includes(source.type) && !source.nullable);
        const prop = source.type==='array' ? {type:'array',items:{type:source.items.type ?? 'object'}} : {type:source.type};
        before.properties[field] = prop;
        const required = original.required.includes(field);
        if (required) before.required.push(field);
        if (rule==='CG012' || rule==='CG013') assert.ok(required);
        if (rule!=='CG012') {
          if (required && rule!=='CG013') after.required.push(field);
          after.properties[field] = rule==='CG014' ? {type:source.type==='string'?'integer':'string'}
            : rule==='CG016' ? {...prop,nullable:true} : prop;
        }
        const location='/responses/'+status+'/content/application~1json/schema/properties/'+field;
        fieldChecks.push({id,operation,rule,location,field});
      }
      (reads[path] ??= {})[verb] = stub(path,status,before);
      (mutated[path] ??= {})[verb] = stub(path,status,after);
    }
  }
  assert.deepEqual(new Set(callChecks.map(e=>e.id)),selected);
  assert.equal(callChecks.length,selected.size);
  const a = await compare(dir,providerName+'-calls',calls,changed,callChecks);
  const b = await compare(dir,providerName+'-fields',reads,mutated,fieldChecks);
  return {bindings,findings:[...a.findings,...b.findings],expected:new Map([...a.expected,...b.expected])};
}
