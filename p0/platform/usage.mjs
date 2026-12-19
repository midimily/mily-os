// Billing is a separate platform capability. A business grant alone is never enough.
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs';
import {demand} from '../identity/policy.mjs';

const directory='/run/mily-ai-usage';
const audience={businessId:'vite-ai',environment:'production'};
const limit=10_000_000_000,warning=6_000_000_000;
const day=ms=>new Date(ms).toISOString().slice(0,10);
const valid=n=>Number.isSafeInteger(n)&&n>=0;
function check(ok){if(!ok)throw Error('invalid_usage');}

export function canViewUsage(subject,business) {
  return subject==='operator'&&business.id===audience.businessId&&business.environment===audience.environment;
}

export function readProjection(path=directory) {
  const parent=lstatSync(path);
  check(parent.isDirectory()&&(parent.mode&0o777)===0o750&&parent.gid===process.getgid());
  const fd=openSync(path+'/summary.json',constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const file=fstatSync(fd);
    check(file.isFile()&&file.nlink===1&&file.uid===parent.uid&&file.gid===parent.gid&&
      (file.mode&0o777)===0o640&&file.size>0&&file.size<=65536);
    return JSON.parse(readFileSync(fd,'utf8'));
  } finally {closeSync(fd);}
}

function totals() {return {calls:0,held:0,input:0,output:0,settled:0,reserved:0};}
function add(dest,row) {
  for(const key of Object.keys(totals())) {
    check(valid(row[key])&&valid(dest[key]+row[key]));
    dest[key]+=row[key];
  }
}
export function summarizeUsage(data,now) {
  check(data.format===1&&valid(data.asOf)&&data.asOf<=now&&typeof data.pending==='boolean'
    &&Array.isArray(data.rows)&&data.rows.length<=256);
  const today=day(now),month=today.slice(0,7);
  const expiresAt=Math.min(data.asOf+240000,Date.parse(day(data.asOf))+86400000);
  if(now>=expiresAt)return {state:'stale'};
  const previous=day(Date.parse(month+'-01')-86400000).slice(0,7);
  const periods=[month,previous].map(id=>({month:id,...totals(),models:[],days:[]}));
  const seen=new Set();
  for(const row of data.rows) {
    const key=row.day+'/'+row.model;
    check(typeof row.day==='string'&&/^\d{4}-\d\d-\d\d$/.test(row.day)&&day(Date.parse(row.day))===row.day
      &&row.day<=today&&typeof row.model==='string'&&/^[a-z0-9.-]{2,72}-\d{4}-\d{2}-\d{2}$/.test(row.model)
      &&!seen.has(key)&&row.calls>0&&row.held<=1&&row.held<=row.calls&&Boolean(row.held)===Boolean(row.reserved));
    seen.add(key);
    const period=periods.find(p=>p.month===row.day.slice(0,7));
    check(period);
    add(period,row);
    for(const [list,name] of [[period.models,'model'],[period.days,'day']]){
      let entry=list.find(item=>item[name]===row[name]);
      if(!entry){entry={[name]:row[name],...totals()};list.push(entry);}
      add(entry,row);
    }
  }
  check(periods[0].held+periods[1].held<=Number(data.pending));
  for(const p of periods) {
    check(p.settled+p.reserved<=100_000_000_000); // legacy ceiling before the reduction
    p.remaining=Math.max(0,limit-p.settled-p.reserved);
    p.warning=p.settled>=warning;
    p.days.sort((a,b)=>b.day.localeCompare(a.day));
    p.models.sort((a,b)=>b.settled-a.settled);
  }
  return {state:'available',scope:'platform',asOf:data.asOf,expiresInMs:expiresAt-now,
    pending:data.pending,warning,limit,periods};
}

export function readUsage(store,token,source=readProjection,clock=Date.now) {
  const fence=store.beginBusinessMonitoringRead(token,audience);
  demand(canViewUsage(fence.subject,fence.business),404,'feature_unavailable');
  let result;
  try {result=summarizeUsage(source(),clock());}
  catch {result={state:'unavailable'};}
  store.finishBusinessMonitoringRead(token,fence);
  return result;
}
