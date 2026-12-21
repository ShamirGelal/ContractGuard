// Lambda Node 24 provides the AWS SDK v3 clients. No AWS code runs in React.
import {S3Client,GetObjectCommand} from '@aws-sdk/client-s3';
import {DynamoDBClient,GetItemCommand,PutItemCommand,QueryCommand} from '@aws-sdk/client-dynamodb';
import {readFile} from 'node:fs/promises';
import {api,indexMessage,response} from './service.js';

const env = process.env;
const settings = {
  bucket:env.BUCKET,repositoryId:env.REPOSITORY_ID,repository:env.REPOSITORY,
  retention:Number(env.RETENTION_DAYS),issuer:env.ISSUER,client:env.CLIENT_ID,domain:env.DOMAIN
};
const s3 = new S3Client({});
const db = new DynamoDBClient({});
const TableName = env.TABLE;
const key = id=>({repo:{S:settings.repositoryId},id:{S:id}});
function row(item) {
  const summary = JSON.parse(item.summary.S);
  if (summary.id!==item.id.S || item.repo.S!==settings.repositoryId) throw Error('Invalid index');
  return {summary,expires:Number(item.expires.N),size:Number(item.bytes.N)};
}
const store = {
  async read(Key,Range) {
    const result = await s3.send(new GetObjectCommand({Bucket:settings.bucket,Key,Range}));
    return Buffer.from(await result.Body.transformToByteArray());
  },
  async insert({summary,size,expires}) {
    try {
      await db.send(new PutItemCommand({TableName,ConditionExpression:'attribute_not_exists(#repo)',
        ExpressionAttributeNames:{'#repo':'repo'},
        Item:{...key(summary.id),summary:{S:JSON.stringify(summary)},expires:{N:String(expires)},bytes:{N:String(size)}}}));
    } catch (error) {
      if (error.name!=='ConditionalCheckFailedException') throw error;
    }
  },
  async item(id) {
    const result = await db.send(new GetItemCommand({TableName,Key:key(id),ConsistentRead:true}));
    return result.Item && row(result.Item);
  },
  async page(after,min) {
    const result = await db.send(new QueryCommand({TableName,Limit:100,ScanIndexForward:false,ConsistentRead:true,
      KeyConditionExpression:'#repo = :repo AND #id >= :min',ExclusiveStartKey:after ? key(after) : undefined,
      ExpressionAttributeNames:{'#repo':'repo','#id':'id'},
      ExpressionAttributeValues:{':repo':{S:settings.repositoryId},':min':{S:min}}}));
    return {rows:result.Items.map(row),cursor:result.LastEvaluatedKey?.id.S};
  }
};

export async function index(event) {
  const batchItemFailures = [];
  for (const record of event.Records) {
    try { await indexMessage(record.body,settings,store); }
    catch {
      console.error('History indexing failed',record.messageId);
      batchItemFailures.push({itemIdentifier:record.messageId});
    }
  }
  return {batchItemFailures};
}

export async function http(event) {
  try {
    const path = event.rawPath;
    if (path.startsWith('/api/')) return await api(event,settings,store);
    if (path==='/health') return response(200,{status:'ok'});
    if (path==='/auth-config.json') return response(200,{client:settings.client,domain:settings.domain});
    if (path!=='/' && !/^\/assets\/[\w-]+\.(js|css)$/.test(path)) return response(404,{});
    const file = path==='/' ? '/index.html' : path;
    const mime = path==='/' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css';
    const body = await readFile(new URL('./client'+file,import.meta.url),'utf8');
    return {statusCode:200,body,headers:{...response(200,{}).headers,'content-type':mime+'; charset=utf-8',
      'content-security-policy':"default-src 'self'; connect-src 'self' "+settings.domain+"; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'"}};
  } catch (error) {
    if (error.code==='ENOENT') return response(404,{});
    console.error('Dashboard request failed',event.requestContext.requestId);
    return response(503,{error:'History unavailable'});
  }
}
