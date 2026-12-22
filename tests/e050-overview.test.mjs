import test from 'node:test';
import assert from 'node:assert/strict';
import {minuteHistory} from '../p0/alpha/heartbeat.js';
import {category} from '../p0/alpha/product-panel.js';
import {evaluateProduct} from '../p0/alpha/product.mjs';
import {deadlines} from '../p0/alpha/diagnostic-panel.js';
import {notification,businessReading} from '../p0/alpha/resource-panel.js';
import {fixture} from '../scripts/release/e050/fixtures.mjs';

const now=Date.UTC(2026,11,22,8,25,22);
const prod=fixture('businesses',now).businesses[0];
const get=path=>fixture('businesses/vite-ai/production/'+path,now);

test('overview minutes preserve missing slots and any failure even after recovery within the minute',()=>{
  const data=get('trends/1h');
  data.groups[1].series[1].points[3]={value:1,min:0,max:1,count:2};
  const {series,left}=minuteHistory(data,prod,200);
  assert.equal(series.live[3],0);
  assert.equal(series.live[4],1);
  assert.equal(series.live[12],null);
  assert.equal(series.cpu[12],null);
  assert.equal(series.ready.filter(x=>x!==null).length,0);
  assert.equal(left,59800);
});

test('overview history rejects wrong scopes, expired reads, wrong buckets and malformed values',()=>{
  const data=get('trends/1h');
  assert.throws(()=>minuteHistory(data,{...prod,environment:'test'},0));
  assert.throws(()=>minuteHistory(data,{...prod,id:'other'},0));
  for(const change of [{window:'24h'},{width:300000},{start:data.start-1},{authorizationExpiresAt:now+5}]){
    assert.throws(()=>minuteHistory({...data,...change},prod,5));
  }
  for(const invalid of [2,-1,.3,null,Infinity]){
    data.groups[1].series[1].points[0]={value:invalid,min:0,max:1,count:1};
    assert.throws(()=>minuteHistory(data,prod,0));
  }
  data.groups[1].series[1].points.pop();
  assert.throws(()=>minuteHistory(data,prod,0));
});

test('the four status filters partition the twelve base checks across failures and expiry',()=>{
  const raw=get('overview');
  raw.checks[6].status='fail';
  raw.checks[6].value='fail';
  raw.checks[1].expiresAt=now;
  const view=evaluateProduct(raw,now);
  assert.equal(view.health,'unavailable');
  const counts={pass:0,fail:0,expired:0,unknown:0};
  for(const c of view.checks)counts[category(c)]++;
  assert.deepEqual(counts,{pass:5,fail:1,expired:1,unknown:5});
  assert.equal(view.coverage.fresh,6);
});

test('the independent robot card never reuses percentages for empty, missing or expired observations',()=>{
  const data=get('diagnostics');
  assert.equal(businessReading(notification(data))[0],'85.00%');
  for(const quality of ['missing','no_samples','clock_skew','expired']){
    data.platform.robot.quality=quality;
    const row=notification(data);
    assert.equal(row.value,null);
    assert.equal(businessReading(row)[0],'未知');
  }
  data.platform.robot={quality:'missing',value:null};
  assert.equal(notification(data).quality,'missing');
  data.platform.robot=null;
  assert.equal(notification(data),null);
});

test('the robot view uses the earliest applicable authorization or evidence deadline and checks identity',()=>{
  const data=get('diagnostics');
  data.platform.robot.expiresAt=now+150000;
  assert.equal(deadlines(data,prod,true),150000);
  assert.equal(deadlines(data,prod),66000);
  assert.throws(()=>deadlines(data,{...prod,platformUsage:false},true));
  assert.throws(()=>deadlines({...data,extension:null},prod,true));
  data.extension.authorizationExpiresAt=now+50;
  assert.equal(deadlines(data,prod,true),50);
  data.authorizationExpiresAt=now+25;
  assert.equal(deadlines(data,prod,true),25);
  assert.throws(()=>deadlines(data,{...prod,environment:'test'},true));
  data.platform.robot.expiresAt=now;
  assert.throws(()=>deadlines(data,prod,true));
  data.platform.robot.expiresAt=now+10;
  data.platform.robot.resourceKey='unexpected';
  assert.throws(()=>deadlines(data,prod,true));
});
