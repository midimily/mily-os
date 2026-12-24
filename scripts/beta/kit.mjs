// Build a local candidate. Never reuse the service authority or persist a signing secret.
import {generateKeyPairSync,sign} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from '../lib/foundation.mjs';
import {version,receiver,sha,createProposal,environments} from '../../tools/beta-kit/sdk.mjs';
import {simulate} from '../../tools/beta-kit/simulate.mjs';
import {filename,roles,verifyBundle} from '../../tools/beta-kit/verify.mjs';

const dir='tools/beta-kit/',sample='docs/integration/beta/',wire='docs/integration/wire/';
const schemas=['manifest.v1.json','task.v1.json','ratio.v1.json'];
const common=[
  'p0/identity/policy.mjs','p0/collector/application-protocol.mjs','p0/collector/protocol.mjs',dir+'sdk.mjs',
  ...['contract.mjs','review.mjs','input.mjs','batch.mjs','exchange.mjs',...schemas.map(f=>'schema/'+f)].map(f=>'tools/monitoring-kit/'+f)
];
const developer=[...common,'p0/platform/ingest.mjs',dir+'simulate.mjs',dir+'project.mjs'];
const examples=['manifest.json','job.sample.json','ratio.sample.json'];
const json=value=>JSON.stringify(value,null,2)+'\n';
function source(file){
  const path=join(root,file);
  if(realpathSync(path)!==path)throw Error('unsafe_source');
  return readFileSync(path);
}

function inventory(role){
  const files=new Map();
  const add=(to,from)=>files.set(to,source(from));
  files.set('kit.json',json({role,version,receiver,environments,production:false,
    node:['22.22','24.19'],hostSampling:'Linux /proc',protocols:{host:1,batch:2,manifest:1,templates:['task.v1','ratio.v1']}}));
  if(role==='standard'){
    for(const name of ['README.md','interfaces.json'])add(name,dir+'standard/'+name);
    for(const name of ['active.v1.json','batch.v2.json','host.v1.json','receipt.json'])add('schema/'+name,dir+'standard/'+name);
    for(const name of schemas)add('schema/'+name,'tools/monitoring-kit/schema/'+name);
    for(const name of ['host.json','host.receipt.json'])add('examples/'+name,wire+name);
    for(const name of [...examples,'rejections.json'])add('examples/'+name,sample+name);
    const proposal=createProposal('test','-',join(root,sample,'manifest.json'));
    const {definitions,project_key}=JSON.parse(proposal.manifest_json),now=proposal.samples[0].observed_at;
    const sim=simulate({project_key,environment:'test',proposal,expiresAt:now+60000});
    try{
      const events=definitions.map(({id},i)=>({id,sample:proposal.samples[i]}));
      const batch=sim.prepare('b'.repeat(32),1,events,now);
      const ack=sim.accept('business',batch.body,now);
      batch.match(ack);
      files.set('examples/active.json',json(sim.receipt));
      files.set('examples/batch.json',batch.body);
      files.set('examples/batch.receipt.json',json(ack));
    }finally{sim.close();}
  }else if(role==='skill'||role==='sdk'){
    const base=role==='skill'?'assets/':'';
    if(role==='skill'){
      for(const name of ['SKILL.md','agents/openai.yaml','references/review.md','scripts/starter.mjs'])
        add(name,dir+'mily-monitoring-onboard/'+name);
    }else{
      add('cli.mjs',dir+'cli.mjs');
      add('README.md',dir+'SDK.md');
    }
    files.set(base+'library.json',json(developer));
    for(const name of developer)add(base+'vendor/'+name,name);
    for(const name of ['README.md','verify.mjs','monitoring.test.mjs','adapter.mjs','adapter.test.mjs'])
      add(base+'templates/'+name,dir+'templates/'+name);
    for(const name of examples)add(base+'templates/'+name,sample+name);
    add(base+'templates/host.json',wire+'host.json');
  }else{
    for(const name of [...common,dir+'spool.mjs'])add('vendor/'+name,name);
    add('README.md',dir+'OPERATIONS.md');
    add('config.example.json',dir+'config.example.json');
    if(role==='runtime'){
      for(const name of [dir+'sender.mjs','p0/collector/sample.mjs'])add('vendor/'+name,name);
      add('send.mjs',dir+'send.mjs');
    }else add('manage.mjs',dir+'manage.mjs');
  }
  return files;
}

// Stable ZIP names, timestamps, permissions and order. No directory traversal of the checkout.
function zip(files){
  const data=Object.fromEntries([...files].map(([k,v])=>[k,Buffer.from(v).toString('base64')]));
  return execFileSync('python3',['-I','-B','-c',String.raw`
import base64, io, json, sys, zipfile
out=io.BytesIO()
with zipfile.ZipFile(out,'w') as archive:
    for name,content in sorted(json.load(sys.stdin).items()):
        info=zipfile.ZipInfo(name)
        info.external_attr=0o100644<<16
        info.compress_type=zipfile.ZIP_DEFLATED
        archive.writestr(info,base64.b64decode(content,validate=True))
sys.stdout.buffer.write(out.getvalue())
`],{input:JSON.stringify(data),maxBuffer:2097152,timeout:15000});
}
// A product agent needs no server, sender, identity or installation capability.
// Keep this ZIP byte-stable so the independently delivered digest covers the web download.
export function agentArchive(){
  const files=new Map([['README.md',source(dir+'AGENT.md')],['handoff.mjs',source(dir+'handoff.mjs')]]);
  for(const [role,folder] of [['skill','mily-monitoring-onboard'],['sdk','sdk'],['standard','standard']])
    for(const [name,data] of inventory(role))files.set(folder+'/'+name,data);
  return zip(files);
}
export function buildKit(destination){
  if(!destination){
    const parent=join(root,'artifacts');
    mkdirSync(parent,{recursive:true});
    if(realpathSync(parent)!==parent)throw Error('unsafe_output');
    destination=mkdtempSync(join(parent,'mily-os-'+version+'-'));
  }else mkdirSync(destination,{mode:0o700});
  const directory=realpathSync(destination),release=join(directory,'release'),trust=join(directory,'trust');
  for(const path of [release,trust])mkdirSync(path,{mode:0o700});
  const save=(file,body)=>writeFileSync(file,body,{flag:'wx',mode:0o600});
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const pem=publicKey.export({format:'pem',type:'spki'}),key=join(trust,'verify.pem');
  save(key,pem);
  save(join(directory,'verify.mjs'),source(dir+'verify.mjs'));
  function signed(name,data){
    save(join(release,name),data);
    save(join(release,name+'.sig'),sign(null,Buffer.from(data),privateKey));
  }
  const packages=roles.map(role=>{
    const file=filename(role),archive=zip(inventory(role));
    signed(file,archive);
    return {role,file,bytes:archive.length,sha256:sha(archive)};
  });
  const issuedAt=Date.now();
  const record={format:1,channel:'local-candidate',version,receiver,production:false,keySha256:sha(pem),
    issuedAt,expiresAt:issuedAt+30*86400000,packages};
  signed('release.json',json(record));
  for(const role of roles)verifyBundle(release,key,role,receiver);
  return {directory,...record};
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  console.log(JSON.stringify(buildKit()));
}
