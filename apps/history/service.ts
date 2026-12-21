import {maxBytes,type Summary} from '../web/reports.ts';
import {objectKey,validId,validate,type Scope} from './record.ts';

export type Settings = Scope & {bucket:string; retention:number; issuer:string; client:string; domain:string};
export type Row = {summary:Summary; size:number; expires:number};
export type Store = {
  read:(key:string,range?:string)=>Promise<Buffer>;
  insert:(row:Row)=>Promise<void>;
  item:(id:string)=>Promise<Row|undefined>;
  page:(after:string|undefined,min:string)=>Promise<{rows:Row[];cursor?:string}>;
};

// S3 notifications and SQS retries are at-least-once. A conditional insert
// preserves the first timestamp and never extends retention on redelivery.
export async function indexMessage(body:string,settings:Settings,store:Store,now=Date.now()) {
  const event = JSON.parse(body);
  if (event.Event==='s3:TestEvent') return;
  if (!Array.isArray(event.Records) || !event.Records.length) throw Error('Missing notification');
  for (const record of event.Records) {
    const object = record.s3.object;
    const key = decodeURIComponent(object.key.replaceAll('+',' '));
    const id = key.split('/').at(-1)!.replace(/\.json$/,'');
    if (record.s3.bucket.name!==settings.bucket || key!==objectKey(settings,id) ||
        !Number.isSafeInteger(object.size) || object.size<=0 || object.size>maxBytes) throw Error('Unexpected object');
    const bytes = await store.read(key);
    if (bytes.length!==object.size) throw Error('Report size mismatch');
    const summary = validate(JSON.parse(bytes.toString('utf8')),settings,key);
    const expires = Math.floor(summary.time/1000)+settings.retention*86400;
    if (summary.time>now+300000) throw Error('Future timestamp');
    if (expires>Math.floor(now/1000)) await store.insert({summary,size:object.size,expires});
  }
}

type Request = {
  rawPath:string; queryStringParameters?:Record<string,string>;
  requestContext:{http:{method:string};authorizer?:{jwt?:{claims?:Record<string,string>}}};
};
const chunk = 3*1024*1024; // Leaves room for Lambda's base64 envelope.
export function response(statusCode:number,body:unknown) {
  return {statusCode,headers:{'content-type':'application/json','cache-control':'no-store',
    'x-content-type-options':'nosniff','referrer-policy':'no-referrer'},body:JSON.stringify(body)};
}

export async function api(event:Request,settings:Settings,store:Store,now=Date.now()) {
  // The HTTP API JWT authorizer verifies the signature, time, audience and
  // scope. Each instance has a dedicated invite-only pool for one repository.
  const claims = event.requestContext.authorizer?.jwt?.claims;
  if (event.requestContext.http.method!=='GET' || !claims?.sub || claims.token_use!=='access' ||
      claims.iss!==settings.issuer || claims.client_id!==settings.client) return response(403,{error:'Forbidden'});
  const path = event.rawPath;
  const params = event.queryStringParameters ?? {};
  const authorized = (row:Row) => row.summary.repository===settings.repository &&
    row.expires>Math.floor(now/1000) && validId(row.summary.id);
  if (path==='/api/scans') {
    if (Object.keys(params).some(k=>k!=='cursor') || (params.cursor!==undefined && !validId(params.cursor))) {
      return response(400,{error:'Invalid cursor'});
    }
    const min = String(now-settings.retention*86400000);
    const {rows,cursor} = await store.page(params.cursor,min);
    return response(200,{demo:false,live:true,skipped:0,cursor,scans:rows.filter(authorized).map(r=>r.summary)});
  }
  const id = path.slice('/api/scans/'.length);
  if (!path.startsWith('/api/scans/') || !validId(id)) return response(404,{error:'Unknown scan'});
  const part = params.part ?? '0';
  if (Object.keys(params).some(k=>k!=='part') || !/^(0|[1-9]\d?)$/.test(part)) return response(400,{error:'Invalid part'});
  const row = await store.item(id);
  if (!row || !authorized(row) || row.summary.id!==id) return response(404,{error:'Unknown scan'});
  const offset = Number(part)*chunk;
  if (offset>=row.size || row.size>maxBytes) return response(416,{error:'Invalid range'});
  const end = Math.min(offset+chunk,row.size)-1;
  const bytes = await store.read(objectKey(settings,id),'bytes='+offset+'-'+end);
  if (bytes.length!==end-offset+1) throw Error('Incomplete evidence');
  return {statusCode:200,isBase64Encoded:true,headers:{'content-type':'application/octet-stream',
    'cache-control':'no-store','x-content-type-options':'nosniff','x-report-parts':String(Math.ceil(row.size/chunk))},
    body:bytes.toString('base64')};
}
