import React from 'react';
import {day, type Summary} from '../reports.ts';
import {shortDate} from './shared.tsx';

export function daysEndingToday(count: number) {
  const now = new Date();
  return Array.from({length:count},(_,i) =>
    new Date(now.getFullYear(),now.getMonth(),now.getDate()-count+i+1).getTime());
}

export function Charts({scans,days,select}:{scans:Summary[];days:number[];select:(date:string)=>void}) {
  const bins = new Map(days.map(time => [day(time),{time,breaking:0,review:0,count:0}]));
  const outcomes = {pass:0,fail:0,incomplete:0};
  let breaking = 0, review = 0;
  for (const scan of scans) {
    const bin = bins.get(day(scan.time))!;
    bin.count++;
    bin.breaking += scan.breaking;
    bin.review += scan.review;
    breaking += scan.breaking;
    review += scan.review;
    outcomes[scan.decision as keyof typeof outcomes]++;
  }
  const bars = [...bins.values()];
  const step = Math.max(1, Math.ceil(Math.max(...bars.map(b => b.breaking + b.review))/4));
  const total = scans.length;
  const labels = {pass:'Passed',fail:'Failed',incomplete:'Incomplete'};
  const slices = (Object.keys(labels) as (keyof typeof labels)[]).map(key => ({
    key,count:outcomes[key],percent:outcomes[key]*100/total
  }));
  return <div className="charts">
    <section className="panel trend">
      <div className="row">
        <h2>Findings over time</h2>
        <div className="legend"><span><i className="dot breaking"/>Breaking <b>{breaking}</b></span>
          <span><i className="dot review"/>Review <b>{review}</b></span></div>
      </div>
      <div className="plot">
        {[4,3,2,1,0].map(n => <div className="gridline" key={n}><span>{n*step}</span></div>)}
        <div className="bars">
          {bars.map(({time,breaking,review,count},i) => {
            const info = shortDate(time) + ' · ' + count + (count === 1 ? ' scan' : ' scans') +
              ' · ' + breaking + ' breaking · ' + review + ' review';
            const height = (breaking+review)*25/step;
            return <button type="button" key={time} aria-label={info} disabled={!count} onClick={() => select(day(time))}>
              <svg width="100%" height="100%" aria-hidden="true">
                <rect width="100%" height={height+'%'} y={100-height+'%'} rx="4" className={review?'review':'breaking'}/>
                {breaking>0 && review>0 && <rect width="100%" height={breaking*25/step+'%'} y={100-breaking*25/step+'%'} className="breaking"/>}
                {count>0 && !height && <rect width="100%" height="2%" y="98%" rx="2" className="zero"/>}
              </svg>
              {i%Math.ceil(days.length/7) === 0 && <small>{shortDate(time)}</small>}
              <span className="tip">{info}</span>
            </button>;
          })}
        </div>
      </div>
    </section>
    <section className="panel outcomes">
      <h2>Policy outcomes</h2>
      <div className="distribution">
        <div className="ring">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            {slices.map(({key,percent},i) => <circle key={key} cx="60" cy="60" r="50" pathLength="100"
              fill="none" strokeWidth="16" className={key} transform="rotate(-90 60 60)"
              strokeDasharray={percent+' 100'} strokeDashoffset={-slices.slice(0,i).reduce((sum,s) => sum+s.percent,0)}/>)}
          </svg>
          <div><strong>{total}</strong>Scans</div>
        </div>
        <div className="ratios">{slices.map(({key,count,percent}) => <div key={key}>
          <span><i className={'dot '+key}/>{labels[key]}</span><b>{count}</b><span>{+percent.toFixed(1)}%</span>
        </div>)}</div>
      </div>
    </section>
  </div>;
}
