// Portable replay of a completed invitation trial. A digest must come from
// the reviewer's trusted handoff. This file cannot establish its own origin.
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {observation} from './observe-report.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
function check(ok){if(!ok)throw Error('invalid_review');}
const exact=(row,names)=>row&&isDeepStrictEqual(Object.keys(row).sort(),names.split(' ').sort());
const measured='end elapsed memory peak oom cpuUs tmpUsed';
function validate({format,identity,container,eventsSha256,events},now){
  check(format==='mily-os/invitation-observation/1'&&
    exact(identity,'mode image accounting flow operator workflow kitRelease build release kit receiver manifest driver packages')&&
    exact(identity.packages,'standard sdk skill operator runtime')&&identity.flow==='invitation-v1'&&
    ['build','kit','image'].every(key=>typeof identity[key]==='string')&&
    ['quick','day'].includes(identity.mode)&&/^beta-test-\d+$/.test(identity.build)&&
    /^\d+\.\d+\.\d+-beta\.\d+$/.test(identity.kit)&&identity.receiver==='beta-multi-v1'&&
    exact(container,'running exit oom restarts startedAt finishedAt')&&Array.isArray(events));
  check(sha(events.map(e=>JSON.stringify(e)+'\n').join(''))===eventsSha256);
  const result=observation(identity,events,container,now);
  check(result.state===(identity.mode==='day'?'day_observed':'quick_verified'));
  // Explicitly reject extra log fields before an artifact can leave the lab.
  check(['arm64','x64'].includes(result.arch));
  for(const row of events.slice(1,-1)){
    check(exact(row,'type i at seq points inventory hostAt hostReceived taskReceived ratioAt '+measured+
      (row.rotation?' rotation':''))&&exact(row.seq,'host business')&&
      exact(row.inventory,'hot hotLimit blocks archived pruned'));
  }
  check(exact(events.at(-1),'type '+measured+' retired'));
  return result;
}

export function makeReview(identity,container,events,eventsSha256,now=Date.now()){
  const record={format:'mily-os/invitation-observation/1',identity,container,eventsSha256,events};
  validate(record,now);
  const data=JSON.stringify(record,null,2)+'\n';
  return {data,sha256:sha(data)};
}

export function verifyReview(bytes,expected,now=Date.now()){
  check(bytes.length<=4*1024*1024&&sha(bytes)===expected);
  const record=JSON.parse(bytes.toString());
  check(exact(record,'format identity container eventsSha256 events'));
  const result=validate(record,now);
  return {...result,eventsSha256:record.eventsSha256,reviewSha256:expected,offlineReplay:true,manualReviewRequired:true};
}
