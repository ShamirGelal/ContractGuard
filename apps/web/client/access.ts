import {maxBytes,type Catalog,type Entry} from '../reports.ts';

export const hosted = location.hostname!=='127.0.0.1' && location.hostname!=='localhost';
type Login = {client:string;domain:string};
let config: Login;
const redirect = location.origin+'/';

const base64url = (bytes:Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const nonce = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

// Hosted mode uses a public Cognito client and authorization code + PKCE.
// The local link's fragment is never accepted as a cloud credential.
export async function connect() {
  if (!hosted) {
    const key = new URLSearchParams(location.hash.slice(1)).get('key');
    if (key) {
      sessionStorage.setItem('access',key);
      history.replaceState(null,'',location.pathname);
    }
    return;
  }
  const res = await fetch('/auth-config.json');
  if (!res.ok) throw Error('Configuration unavailable');
  config = await res.json();
  const query = new URLSearchParams(location.search);
  const code = query.get('code');
  if (code || query.has('error')) {
    history.replaceState(null,'','/');
    const verifier = sessionStorage.getItem('verifier');
    const state = sessionStorage.getItem('state');
    sessionStorage.removeItem('verifier');
    sessionStorage.removeItem('state');
    if (!code || !state || state!==query.get('state') || !verifier) throw Error('Invalid login');
    const response = await fetch(config.domain+'/oauth2/token',{method:'POST',redirect:'error',
      body:new URLSearchParams({grant_type:'authorization_code',client_id:config.client,redirect_uri:redirect,
        code,code_verifier:verifier})});
    if (!response.ok) throw Error('Sign in failed');
    const {access_token} = await response.json();
    if (!access_token) throw Error('Missing access token');
    sessionStorage.setItem('access',access_token);
  }
  if (!sessionStorage.getItem('access')) {
    const state = nonce(), verifier = nonce();
    const challenge = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier));
    sessionStorage.setItem('verifier',verifier);
    sessionStorage.setItem('state',state);
    const params = new URLSearchParams({response_type:'code',client_id:config.client,scope:'openid',
      redirect_uri:redirect,state,code_challenge:base64url(new Uint8Array(challenge)),code_challenge_method:'S256'});
    location.replace(config.domain+'/oauth2/authorize?'+params);
    return false;
  }
}

export function signOut() {
  sessionStorage.removeItem('access');
  location.replace(config.domain+'/logout?'+new URLSearchParams({client_id:config.client,logout_uri:redirect}));
}

async function request(path:string) {
  const response = await fetch('/api/scans'+path,{redirect:'error',cache:'no-store',
    headers:{Authorization:'Bearer '+sessionStorage.getItem('access')}});
  if (hosted && response.status===401) {
    sessionStorage.removeItem('access');
    location.replace('/');
  }
  if (!response.ok) throw Error('History unavailable');
  return response;
}

export async function historyPage(cursor?:string):Promise<Catalog> {
  return (await request(cursor?'?cursor='+encodeURIComponent(cursor):'')).json();
}

export async function evidence(id:string):Promise<Entry> {
  const path = '/'+encodeURIComponent(id);
  const first = await request(path);
  if (!hosted) return first.json();
  const count = Number(first.headers.get('x-report-parts'));
  if (!Number.isInteger(count) || count<1 || count>11) throw Error('Invalid report size');
  // Join bytes before decoding so a part boundary can split a Unicode character.
  const parts:ArrayBuffer[] = [];
  let total = 0;
  for (let i=0;i<count;i++) {
    const res = i===0 ? first : await request(path+'?part='+i);
    const part = await res.arrayBuffer();
    total += part.byteLength;
    if (total>maxBytes) throw Error('Report too large');
    parts.push(part);
  }
  const entry = JSON.parse(await new Blob(parts).text());
  if (entry.id!==id) throw Error('Unexpected report');
  return entry;
}
