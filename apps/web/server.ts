import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { demoEntries } from './demo.ts';
import { catalog, readReports, maxFiles, type Entry } from './reports.ts';

export async function readDirectory(root: string) {
  const files = (await readdir(root,{withFileTypes:true})).filter(f => f.isFile() && /\.json$/i.test(f.name));
  const sources = [];
  for (const file of files.slice(0,maxFiles)) {
    try {
      const path = join(root,file.name);
      const info = await lstat(path);
      if (info.isFile()) sources.push({size:info.size,lastModified:info.mtimeMs,text:()=>readFile(path,'utf8')});
    } catch { /* Count unreadable files below. */ }
  }
  const {entries,skipped} = await readReports(sources);
  return {entries,skipped:skipped+files.length-sources.length};
}

// One process owns one fixed snapshot. Paths and repository scope are never
// taken from the request. No dev-server filesystem or arbitrary static routes.
export function dashboard(entries: Entry[], skipped: number, demo: boolean, token: string) {
  const index = catalog(entries,skipped,demo);
  const byId = new Map(entries.map(entry => [entry.id,entry]));
  return createServer(async (req,res) => {
    const path = req.url ?? '';
    const host = '127.0.0.1:' + req.socket.localPort;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    if (req.method !== 'GET' || req.headers.host !== host ||
        (req.headers.origin && req.headers.origin !== 'http://' + host)) {
      res.writeHead(403).end(); return;
    }
    if (path.startsWith('/api/')) {
      if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401).end(); return; }
      const data = path === '/api/scans' ? index :
        path.startsWith('/api/scans/') ? byId.get(path.slice('/api/scans/'.length)) : undefined;
      if (!data) { res.writeHead(404).end(); return; }
      res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
      return;
    }
    if (path === '/favicon.ico') { res.writeHead(204).end(); return; }
    const type = path === '/' ? 'text/html' : /^\/assets\/[\w-]+\.(js|css)$/.test(path)
      ? path.endsWith('.js') ? 'text/javascript' : 'text/css' : undefined;
    if (type) {
      try {
        const body = await readFile(new URL('./client/dist' + (path === '/' ? '/index.html' : path),import.meta.url));
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'}).end(body);
        return;
      } catch { /* Unknown asset */ }
    }
    res.writeHead(404).end();
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--reports' || !args[1])) {
    throw Error('Usage: npm run dashboard -- [--reports directory]');
  }
  const {entries,skipped} = args.length ? await readDirectory(args[1]) : {entries:await demoEntries(),skipped:0};
  const token = randomBytes(32).toString('hex');
  const server = dashboard(entries,skipped,!args.length,token);
  server.listen(0,'127.0.0.1',() => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      console.log('Open this private local URL in your browser. Keep the link private.');
      console.log('http://127.0.0.1:' + address.port + '/#key=' + token);
    }
  });
}
