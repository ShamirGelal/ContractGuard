import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {compareFiles} from '../../packages/engine/compare.ts';
import {records} from './upload.ts';
import {api,indexMessage,type Row,type Store} from './service.ts';
import {payload} from './record.ts';

// Exercise the built app and actual HTTP handler without any AWS credentials.
const {chromium} = createRequire(import.meta.url)('playwright') as typeof import('playwright');
const origin = 'https://history.example';
const settings = {domain:'https://login.example',issuer:'issuer',client:'app',bucket:'example',
  repository:'owner/provider',repositoryId:'1',retention:30};
const target = {repository:settings.repository,repositoryId:1,headRepositoryId:2,pull:42,
  base:'a'.repeat(40),head:'b'.repeat(40),workflow:'a'.repeat(40),policy:{root:'contracts',entries:['api.json']}};
const run = {id:'123',attempt:'1'};
const report = await compareFiles('fixtures/sample/course-v1.openapi.json','fixtures/sample/course-v2.openapi.json');
const [entry] = await records({target,run,status:'success'},JSON.stringify({
  version:1,target,run,recordedAt:Date.now(),entries:[{path:'api.json',report}]
}));
const {key,bytes} = payload(entry,settings);
let item:Row|undefined;
const store:Store = {
  async read(actual) {assert.equal(actual,key); return bytes;},
  async insert(row) {item=row;},
  async item(id) {return id===entry.id ? item : undefined;},
  async page() {return {rows:item?[item]:[]};}
};
const browser = await chromium.launch({channel:'chrome',headless:true});
try {
  const page = await browser.newPage();
  const errors:string[] = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin===settings.domain) {
      if (path==='/oauth2/authorize') {
        assert.equal(url.searchParams.get('code_challenge_method'),'S256');
        const state = url.searchParams.get('state');
        return route.fulfill({status:302,headers:{location:origin+'/?code=mock&state='+state}});
      }
      assert.equal(path,'/oauth2/token');
      assert.ok(new URLSearchParams(req.postData()!).get('code_verifier'));
      return route.fulfill({json:{access_token:'temporary'},headers:{'access-control-allow-origin':origin}});
    }
    assert.equal(url.origin,origin);
    if (path==='/auth-config.json') return route.fulfill({json:{domain:settings.domain,client:settings.client}});
    if (path.startsWith('/api/')) {
      assert.equal(req.headers().authorization,'Bearer temporary');
      const claims = {iss:settings.issuer,client_id:settings.client,token_use:'access',sub:'viewer'};
      const out = await api({rawPath:path,requestContext:{http:{method:req.method()},authorizer:{jwt:{claims}}}},settings,store);
      return route.fulfill({status:out.statusCode,headers:out.headers,
        body:'isBase64Encoded' in out ? Buffer.from(out.body,'base64') : out.body});
    }
    if (path!=='/' && !/^\/assets\/[\w-]+\.(css|js)$/.test(path)) return route.fulfill({status:404});
    return route.fulfill({body:await readFile('.contractguard/lambda/history/client'+(path==='/'?'/index.html':path)),
      contentType:path==='/'?'text/html':path.endsWith('.js')?'application/javascript':'text/css'});
  });
  await page.goto(origin);
  await page.getByText('No scans yet').waitFor();
  assert.equal(await page.getByText('Demo data').count(),0);
  assert.equal(page.url(),origin+'/');
  await indexMessage(JSON.stringify({Records:[{s3:{bucket:{name:settings.bucket},object:{key,size:bytes.length}}}]}),settings,store);
  await page.getByText('Refresh history').click();
  await page.locator('.name').filter({hasText:'owner/provider #42'}).click();
  await page.getByText('CG014',{exact:true}).waitFor();
  assert.equal(await page.getByText('Actions run 123',{exact:false}).getAttribute('href'),
    'https://github.com/owner/provider/actions/runs/123/attempts/1');
  assert.deepEqual(errors,[]);
  console.log('Hosted UI passed with simulated Cognito and storage.');
} finally {await browser.close();}
