import React, {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {catalog,day,filter,maxBytes,maxFiles,readReports,type Catalog,type Entry,type Summary} from '../reports.ts';
import {Charts,daysEndingToday} from './Charts.tsx';
import {Detail} from './Detail.tsx';
import {Decision,Icon,shortDate,type IconName} from './shared.tsx';
import './style.css';
import {connect,hosted,evidence,historyPage,signOut} from './access.ts';

type Dataset = Catalog & {files?:Entry[]};

async function openFiles(files: File[]): Promise<Dataset> {
  if (files.length > maxFiles || files.reduce((n,f) => n+f.size,0) > maxBytes) {
    throw Error('Choose up to 100 reports totaling at most 32 MiB.');
  }
  const {entries,skipped} = await readReports(files);
  if (!entries.length) throw Error('No supported reports found. Choose CLI JSON or a GitHub contractguard-report.json file.');
  return {...catalog(entries,skipped),files:entries};
}

function Select({label,value,change,icon,children}:{label:string;value:string;change:(v:string)=>void;icon?:IconName;children:React.ReactNode}) {
  return <label className="select">{icon && <Icon name={icon}/>}
    <select aria-label={label} value={value} onChange={e=>change(e.target.value)}>{children}</select><Icon name="down"/>
  </label>;
}

function Table({items,open}:{items:Summary[];open:(s:Summary)=>void}) {
  return <table>
    <thead><tr><th>Repository / Contract</th><th>Analysis</th><th>Compatibility</th><th>Findings</th>
      <th>Policy</th><th>Recorded</th><th aria-label="Open"/></tr></thead>
    <tbody>{items.map(s => <tr key={s.id} onClick={()=>open(s)}>
      <td><button className="name"><span className="file"><Icon name="file"/></span>
        <span>{s.repository}{s.revision && ' #'+s.revision.pull}<small>{s.path}{s.revision && ' · '+s.revision.head.slice(0,8)}</small></span>
      </button></td>
      <td data-label="Analysis" className="capitalize">{s.analysis}</td>
      <td data-label="Compatibility"><span className={'compat '+s.compatibility}><i className={'dot '+s.compatibility}/>{s.compatibility}</span></td>
      <td data-label="Findings"><span className="counts">
        {s.breaking>0 && <span className="breaking">{s.breaking} breaking</span>}
        {s.review>0 && <span className="review">{s.review} review</span>}
        {!s.breaking && !s.review && '0'}
      </span></td>
      <td data-label="Policy"><Decision value={s.decision}/></td>
      <td data-label="Recorded"><time dateTime={new Date(s.time).toISOString()} title={new Date(s.time).toLocaleString()}>
        {shortDate(s.time)} · {new Date(s.time).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}
      </time></td>
      <td><Icon name="right"/></td>
    </tr>)}</tbody>
  </table>;
}

const initial = {repo:'',since:'',until:'',state:'',kind:'',search:''};
type View = 'Overview'|'Scan history';

function App() {
  const [data,setData] = useState<Dataset>();
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(true);
  const [view,setView] = useState<View>('Overview');
  const [selected,setSelected] = useState<Entry>();
  const [criteria,setCriteria] = useState(initial);
  const [range,setRange] = useState('14');
  const [page,setPage] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLElement>(null);

  function update(values:Partial<typeof initial>) {
    setPage(0);
    setCriteria(old => ({...old,...values}));
  }
  function navigate(target:View, values?:Partial<typeof initial>) {
    setSelected(undefined);
    setError('');
    setView(target);
    if (values) update(values);
    window.scrollTo(0,0);
    heading.current?.focus();
  }
  async function load(files?:File[]) {
    setBusy(true);
    setError('');
    try {
      if (!files && await connect()===false) return;
      const next = files ? await openFiles(files) : await historyPage();
      setData(next);
      navigate(next.demo ? 'Overview':'Scan history',initial);
    } catch (e) {
      setError(files ? (e as Error).message : hosted ? 'Cannot load history. Check your sign-in and connection.' :
        'Cannot load scans. Open the private link printed by the running dashboard server.');
    } finally { setBusy(false); }
  }
  useEffect(()=>{ void load(); },[]);
  async function refresh(older=false) {
    if (!data?.live || busy) return;
    setBusy(true);
    try {
      const next = await historyPage(older ? data.cursor : undefined);
      if (older) next.scans = [...data.scans,...next.scans];
      else setPage(0);
      setData(next);
      setError('');
    } catch { setError('Could not refresh. The scans shown may be out of date.'); }
    finally { setBusy(false); }
  }
  useEffect(()=>{
    if (!data?.live || busy || selected || page || data.scans.length>100) return;
    const timer = setInterval(()=>{if (!document.hidden) void refresh();},60000);
    return ()=>clearInterval(timer);
  },[data,busy,selected,page]);
  async function open(scan:Summary) {
    if (!data || busy) return;
    setError('');
    setBusy(true);
    try {
      const entry = data.files ? data.files.find(e => e.id===scan.id) : await evidence(scan.id);
      if (!entry) throw Error();
      setSelected(entry);
      window.scrollTo(0,0);
      heading.current?.focus();
    } catch { setError('Could not load scan details. Check the dashboard server and try again.'); }
    finally { setBusy(false); }
  }

  const overview = view === 'Overview';
  const days = daysEndingToday(Number(range));
  const {repo,since,until,search,state,kind} = criteria;
  const scans = data?.scans ?? [];
  const results = overview ? filter(scans,repo,day(days[0]),day(days.at(-1)!)) :
    filter(scans,repo,since,until,search,state,kind);
  const start = overview ? 0 : page*10;
  const rows = results.slice(start,start+(overview ? 5:10));
  const repositories = [...new Set(scans.map(s=>s.repository))].sort();
  const repoFilter = <Select label="Repository" value={repo} change={repo=>update({repo})} icon="repo">
    <option value="">All repositories</option>{repositories.map(name=><option key={name}>{name}</option>)}
  </Select>;
  return <>
    <header><div className="shell">
      <div className="brand"><svg width="33" height="36" viewBox="0 0 32 36" aria-hidden="true">
        <path fill="currentColor" d="M16 1 30 6v10q0 12-14 19Q2 28 2 16V6Z"/>
        <path stroke="white" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" d="m9 17 5 5 9-10"/>
      </svg>ContractGuard</div>
      <nav>{(['Overview','Scan history'] as const).map(name=>
        <button key={name} disabled={busy} aria-current={name===view?'page':undefined} onClick={()=>navigate(name)}>
          <Icon name={name==='Overview'?'overview':'history'}/>{name}
        </button>)}</nav>
      <div className="actions">
        {data?.files && <button className="link" disabled={busy} onClick={()=>load()}>Close reports</button>}
        <input type="file" multiple hidden accept=".json,application/json" ref={picker} onChange={e=>{
          const files = Array.from(e.target.files ?? []);
          if (files.length) void load(files);
          e.target.value='';
        }}/>
        <button className="primary" disabled={busy} onClick={()=>picker.current?.click()}><Icon name="upload"/>Open reports</button>
        {hosted && data && <button className="link" onClick={signOut}>Sign out</button>}
      </div>
    </div></header>
    <main className="shell" tabIndex={-1} ref={heading}>
      {error && <div role="alert">{error} <button className="link" onClick={()=>data?setError(''):load()}>{data?'Dismiss':'Retry'}</button></div>}
      {busy && <p role="status">Loading scans…</p>}
      {data && <>
        {data.skipped>0 && <p role="alert">{data.skipped} file(s) skipped. Check report formats and size limits.</p>}
        {selected ? <Detail entry={selected} demo={data.demo} back={()=>navigate(view)}/> : <>
          <div className="row title">
            <div className="heading"><h1>{overview?'Scan overview':view}</h1>
              {data.demo && <span className="demo">Demo data</span>}
              {data.live && <button disabled={busy} className="link" onClick={()=>refresh()}>Refresh history</button>}</div>
            <div className="controls">{repoFilter}
              {overview && <Select label="Period" value={range} change={setRange} icon="calendar">
                {[7,14,30].map(n=><option key={n} value={n}>Last {n} days</option>)}
              </Select>}
            </div>
          </div>
          {overview && results.length>0 && <Charts scans={results} days={days}
            select={date=>navigate('Scan history',{...initial,repo,since:date,until:date})}/>}
          <section className="panel history">
            {overview ? <div className="row">
              <h2>Recent scans</h2>
              <button className="link" onClick={()=>navigate('Scan history',{...initial,repo})}>View all scans <Icon name="next"/></button>
            </div> : <div className="controls filters">
              <label className="search"><Icon name="search"/><input type="search" aria-label="Search scans"
                placeholder="Repository, file, PR or SHA" value={search} onChange={e=>update({search:e.target.value})}/></label>
              <Select label="Analysis" value={state} change={state=>update({state})}><option value="">All states</option>
                {['complete','partial','invalid','error'].map(v=><option key={v} value={v}>{v}</option>)}</Select>
              <Select label="Finding class" value={kind} change={kind=>update({kind})}><option value="">All findings</option>
                <option value="breaking">Breaking</option><option value="review">Review</option></Select>
              <label>From <input type="date" value={since} onChange={e=>update({since:e.target.value})}/></label>
              <label>To <input type="date" value={until} onChange={e=>update({until:e.target.value})}/></label>
              <button className="link" onClick={()=>update(initial)}>Reset</button>
            </div>}
            {rows.length ? <Table items={rows} open={open}/> : <div className="empty">
              <h2>{scans.length?'No matching scans':'No scans yet'}</h2>
              <p>{scans.length?'Try a different repository, date range or filter.':data.live?
                'Waiting for the first pull request scan.':'Open a ContractGuard JSON report to get started.'}</p>
              {scans.length>0 && <button className="link" onClick={()=>navigate('Scan history',initial)}>Show all scans</button>}
            </div>}
            {!overview && results.length>0 && <div className="row pager">
              <span>{start+1}–{start+rows.length} of {results.length} scans</span>
              <div className="controls"><button disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>
                <button disabled={start+10>=results.length} onClick={()=>setPage(page+1)}>Next</button></div>
            </div>}
          </section>
          {data.cursor && <p role="status">Charts and filters cover the latest {scans.length} contract scans.{' '}
            <button disabled={busy} className="link" onClick={()=>refresh(true)}>Load older scans</button></p>}
          <footer>{data.demo?'Demo history uses fixture comparisons and simulated dates.':data.live?
            'GitHub Actions history. Each contract is listed separately.':
            'Imported reports use scan timestamps when available, otherwise file modification times.'}
            {' '}Reports opened here stay in this tab.</footer>
        </>}
      </>}
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App/>);
