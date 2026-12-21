import React from 'react';

const icons = {
  overview:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  history:'M3 11a9 9 0 1 1 2 7 M3 5v6h6 M12 7v5l3 2',
  upload:'M12 16V3m-5 5 5-5 5 5 M4 14v5q0 2 2 2h12q2 0 2-2v-5',
  repo:'M6 3h13v18H6a2 2 0 0 1-2-2V5q0-2 2-2 M4 19q0-2 2-2h13 M9 3v7l2-1.5 2 1.5V3',
  calendar:'M4 5h16v16H4z M4 10h16 M8 3v4m8-4v4',
  down:'m6 9 6 6 6-6', right:'m9 6 6 6-6 6', next:'M4 12h16m-6-6 6 6-6 6', back:'M20 12H4m6-6-6 6 6 6',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6',
  pass:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M7.5 12l3 3 6-6',
  fail:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9l6 6m-6 0 6-6',
  incomplete:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M12 7v6m0 3.5v.2',
  file:'M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6m-6 4h5'
};
export type IconName = keyof typeof icons;
export function Icon({name}:{name: IconName}) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]}/></svg>;
}

export function Decision({value}:{value:string}) {
  const icon = value === 'pass' ? 'pass' : value === 'fail' ? 'fail' : 'incomplete';
  return <span className={'badge '+icon}><Icon name={icon}/>{value}</span>;
}

export function shortDate(time: number) {
  return new Date(time).toLocaleDateString('en-US',{month:'short',day:'numeric'});
}
