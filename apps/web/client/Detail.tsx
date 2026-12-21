import React, {useState} from 'react';
import type { Consumer, Match, Site } from '../../../packages/dependency-analysis/report.ts';
import {sourceUrl,type Entry} from '../reports.ts';
import {Decision,Icon} from './shared.tsx';

function Location({consumer,at}:{consumer:Consumer;at:Site}) {
  const url = sourceUrl(consumer.repository,consumer.revision ?? '',at.file,at.line);
  const label = at.file+':'+at.line+':'+at.column;
  return <code>{url ? <a href={url} target="_blank" rel="noreferrer">{label}</a> : label}</code>;
}

function Usage({match:m,consumer:c}:{match:Match;consumer:Consumer}) {
  return <article>
    <strong>{c.repository}</strong> · {m.category} via {m.via}{m.conditional === true && ' (conditional)'}
    <p><Location consumer={c} at={m}/> · {m.function}</p><pre>{m.snippet}</pre>
    {m.conflict && <p>Guard rejects {m.conflict.rejects} at <Location consumer={c} at={m.conflict.at}/>{' '}
      <code>{m.conflict.test}</code></p>}
    {m.conflict?.arithmetic && <p>Arithmetic at <Location consumer={c} at={m.conflict.arithmetic}/></p>}
    <details><summary>Trace from <Location consumer={c} at={m.source}/></summary>
      {m.alternativeSources?.map((site,i)=><p key={i}>Other possible source <Location consumer={c} at={site}/></p>)}
      {m.trace?.length ? <ol>{m.trace.map((step,i)=><li key={i}>{step.action} · <Location consumer={c} at={step}/> · {step.function}</li>)}</ol>
        : <p>No intermediate steps recorded.</p>}
    </details>
  </article>;
}

export function Detail({entry,demo,back}:{entry:Entry;demo:boolean;back:()=>void}) {
  const {report:r,revision:rev,repository,path,time} = entry;
  const {impact,explanations:ai,coverage} = r;
  const [term,setTerm] = useState('');
  const [limit,setLimit] = useState(25);
  const visible = r.findings.filter(f=>[f.operation,f.ruleId,f.classification,f.location].some(
    field=>field.toLowerCase().includes(term.toLowerCase().trim())));
  const advice = new Map(ai?.records.map(record=>[record.fingerprint,record]));
  const matches = new Map<string,{match:Match;consumer:Consumer}[]>();
  for (const consumer of impact?.consumers ?? []) {
    for (const match of consumer.matches) {
      const list = matches.get(match.fingerprint) ?? [];
      list.push({match,consumer});
      matches.set(match.fingerprint,list);
    }
  }
  const available = ai?.records.filter(a=>a.status==='available').length;
  return <div className="detail">
    <button className="link" onClick={back}><Icon name="back"/>Back to scans</button>
    <div className="heading"><h1>{repository}{rev && ' #'+rev.pull}</h1>{demo && <span className="demo">Demo data</span>}</div>
    <p>{path} · {new Date(time).toLocaleString()}</p>
    {entry.run && rev && <a href={'https://github.com/'+repository+'/actions/runs/'+entry.run.id+'/attempts/'+entry.run.attempt}
      target="_blank" rel="noreferrer">Actions run {entry.run.id} · Attempt {entry.run.attempt}</a>}
    <section className="panel facts">
      <div>Analysis<strong>{r.analysis}</strong></div>
      <div>Compatibility<strong className={r.compatibility}>{r.compatibility}</strong></div>
      <div>Policy<Decision value={r.decision}/></div>
      <div>AI guidance<strong>{!r.findings.length?'No findings':!ai?.records.length?'Not supplied':
        available?available+' of '+ai.records.length+' available':'Unavailable'}</strong></div>
      <div>Consumer analysis<strong>{impact?.status ?? 'Not requested'}</strong></div>
    </section>
    {(r.analysis!=='complete' || r.diagnostics.length>0) && <section className="notice">
      <h2>Analysis limitations</h2>
      {r.diagnostics.map((d,i)=><p key={i}><b>{d.code}</b> · {d.message} <code>{d.operation} {d.location}</code></p>)}
      {r.analysis!=='complete' && <p>Analysis did not finish. Additional changes may be undetected.</p>}
    </section>}
    <div className="columns">
      <section><h2>Findings ({r.findings.length})</h2>
        {r.findings.length>1 && <div className="controls finding-search">
          <label className="search"><Icon name="search"/><input type="search" aria-label="Search findings"
            placeholder="Rule, operation, class or path" value={term} onChange={e=>{setTerm(e.target.value);setLimit(25)}}/></label>
          {term && <span>{visible.length} matching</span>}
        </div>}
        {!r.findings.length && <p className="panel">No findings reported. {r.analysis!=='complete' && 'Compatibility is unconfirmed.'}</p>}
        {visible.slice(0,limit).map((f,i)=>{
          const a = advice.get(f.fingerprint);
          const uses = matches.get(f.fingerprint) ?? [];
          return <details className="panel finding" key={f.fingerprint} open={i===0}>
            <summary><span className={'badge '+f.classification}>{f.classification}</span> <code>{f.ruleId}</code> {f.operation}</summary>
            <p>{f.reason}</p><code>{f.location}</code>
            <div className="comparison">{(['old','new'] as const).map(side=><div key={side}>
              <h3>{side==='old'?'Before':'After'}</h3>
              <pre>{JSON.stringify(side==='old'?f.before:f.after,null,2)}</pre>
              {f.schemaSources?.[side] && <code>{f.schemaSources[side]}</code>}
            </div>)}</div>
            {a && <>
              <h3>ContractGuard guidance</h3><p>{a.explanation}</p>
              {a.remediations.length>0 && <ul>{a.remediations.map((text,i)=><li key={i}>{text}</li>)}</ul>}
              <h3>{a.status==='available'?'AI suggestions · '+ai?.model:'Offline suggestions'}</h3>
              <p>{a.possibleImpact} {a.consumerAction}</p>
              <small>{a.status==='unavailable'?'AI unavailable ('+a.reason+'). ':''}{a.limitations}</small>
            </>}
            {impact && <>
              <h3>Consumer matches ({uses.length})</h3>
              {uses.map((use,i)=><Usage key={i} {...use}/>)}
              {!uses.length && <p>No matches reported. Other usages may exist.</p>}
            </>}
          </details>;
        })}
        {visible.length>limit && <button className="link" onClick={()=>setLimit(limit+25)}>Show more findings</button>}
      </section>
      <aside>
        <section className="panel"><h2>Coverage</h2>
          <p>{coverage.matchedOperations} of {coverage.oldOperations} baseline operations matched. {coverage.schemaPairs} schema pairs checked.</p>
          <h3>Consumer snapshots</h3>
          <p>{impact?.consumers.length?'Coverage is limited to registered source patterns.':'No consumer evidence supplied.'} Live traffic was not checked.</p>
          {impact?.error && <p>{impact.error}</p>}
          {impact?.consumers.map((c,i)=><article key={i}><b>{c.repository}</b>
            <p>{c.files} {c.files===1?'file':'files'} · {c.matches.length} {c.matches.length===1?'match':'matches'}</p>
            {c.error && <p>{c.error}</p>}
            {c.revision && <code>{c.revision}</code>}
            <details open={c.unresolved.length>0}><summary>{c.unresolved.length} unresolved</summary>
              {c.unresolved.map((g,n)=><p key={n}>{g.reason} {g.at && <Location consumer={c} at={g.at}/>}</p>)}
            </details>
          </article>)}
        </section>
        <details className="panel" open><summary>Revisions &amp; policy</summary>
          {(['old','new'] as const).map(side=>{
            const commit = rev && (side==='old'?rev.base:rev.head);
            const url = commit && sourceUrl(repository,commit,path);
            return <div key={side}><h3>{side==='old'?'Baseline':'Candidate'}</h3>
              {url ? <a href={url} target="_blank" rel="noreferrer">{path} @ {commit}</a> :
                <code>{r.inputs[side].entry} {commit ?? r.inputs[side].sha256 ?? '· No digest'}</code>}
            </div>;
          })}
          <h3>Engine {r.engineVersion} · Ruleset {r.rulesetVersion}</h3>
          <p>Policy hash</p><code>{r.policyHash}</code>
          {ai && <p>{ai.provider} · {ai.model} · Prompt {ai.promptVersion}</p>}
        </details>
      </aside>
    </div>
  </div>;
}
