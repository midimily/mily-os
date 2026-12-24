// Verify the signed public entry first. Use only the Beta manager through the shared login form.
import {readFileSync,realpathSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {root,readJson} from '../../lib/foundation.mjs';
import assert from 'node:assert/strict';
const origin='https://mily.midimily.com:8447';
const edition=process.argv.includes('--e052')?'e052':'e051';
const kit=join(root,'artifacts',edition+'-platform');
const sha=data=>createHash('sha256').update(data).digest('hex');
const {chromium}=createRequire(join(root,'.local/p0/upstream/packages/workshop-frontend/package.json'))('playwright');
const manifest=join(kit,edition.toUpperCase(),'app/release.json');
const live=readJson(manifest);
const beta=readJson('.local/beta-invite/release.json');
execFileSync('bash',[join(kit,'field.sh'),'verify'],{stdio:'pipe'});
assert.equal(sha(readFileSync(manifest)),readJson(join(kit,'release-index.json')).application);
const browser=await chromium.launch({channel:'chrome',headless:true});
let stage='assets';
try{
  const page=await browser.newPage({acceptDownloads:true});
  page.setDefaultTimeout(25000);
  const assets=new Map();
  page.on('response',res=>{
    for(const name of ['index.html','app.js','style.css'])
      if(res.url()===origin+'/'+(name==='index.html'?'':name))assets.set(name,res);
  });
  await page.goto(origin+'/',{timeout:40000});
  assert.ok(page.url()===origin+'/');
  for(const name of ['index.html','app.js','style.css']){
    stage=name;
    const res=assets.get(name);
    assert.ok(res?.ok()&&sha(await res.body())===live.files[name]);
  }
  console.log(JSON.stringify({origin,release:live.platformRelease.releaseId,assetsVerified:true}));
  if(!process.argv.includes('--login'))process.exitCode=0;
  else{
    stage='form';
    await page.locator('#login-form').waitFor();
    const probe=()=>page.evaluate(async()=> (await fetch('/monitor/api/agent.zip',{headers:{'X-Mily-Request':'monitor'}})).status);
    assert.equal(await probe(),401);
    const file=join(root,'.local/beta-invite/manager.txt'),st=lstatSync(file);
    assert.ok(st.isFile()&&st.nlink===1&&st.uid===process.getuid()&&!(st.mode&0o077)&&realpathSync(file)===file);
    const [name,password]=readFileSync(file,'utf8').trimEnd().split('\n');
    assert.ok(name==='manager'&&password&&page.url()===origin+'/');
    stage='manager login';
    await page.fill('#username',name);
    await page.fill('#password',password);
    const [login]=await Promise.all([page.waitForResponse(origin+'/monitor/api/login'),page.click('#login-form button')]);
    console.log(JSON.stringify({managerLogin:login.status()}));
    assert.equal(login.status(),200);
    stage='Beta entry';
    await page.locator('#account').waitFor();
    assert.equal(await page.textContent('#identity'),'manager');
    const state=await page.evaluate(async()=>{
      const get=async name=>(await fetch('/monitor/api/'+name,{headers:{'X-Mily-Request':'monitor'}})).json();
      const {buildId}=await get('session'),{businesses}=await get('businesses');
      return {buildId,hasProduction:businesses.some(b=>b.environment==='production')};
    });
    assert.equal(state.buildId,beta.buildId);
    assert.equal(state.hasProduction,false);
    stage='agent package';
    await page.click('#account summary');
    const [download]=await Promise.all([page.waitForEvent('download'),page.click('#agent-kit')]);
    const data=readFileSync(await download.path());
    assert.equal(sha(data),beta.agentSha256);
    stage='logout';
    if(!await page.isVisible('#logout'))await page.click('#account summary');
    await page.click('#logout');
    await page.locator('#login-form').waitFor();
    assert.equal(await probe(),401);
    console.log(JSON.stringify({...state,downloadVerified:true,logoutVerified:true}));
  }
}catch(error){
  console.error('Public verification incomplete',stage,error.name,/net::ERR_[A-Z_]+/.exec(error.message)?.[0]??'');
  process.exitCode=1;
}finally{await browser.close();}
