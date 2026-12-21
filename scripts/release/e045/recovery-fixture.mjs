// Isolated Linux recovery fixture. No access to the platform approval directory.
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {issueProduction} from '../../../deploy/e045/authority.mjs';
import {pilotControl} from '../../../deploy/e045/pilot.mjs';
import {PlatformRegistry} from '../../../p0/platform/registry.mjs';
import {issuer,sample} from '../e039/fixture.mjs';

process.umask(0o077);
const {privateKey:key,publicKey}=generateKeyPairSync('ed25519');
const pem=publicKey.export({type:'spki',format:'pem'}),testPem=issuer().pem;
const instance=join(process.cwd(),'synthetic');
mkdirSync(instance);
const destination=join(instance,'resources-production');
const {activation:grant,token}=issueProduction({key,pem,testPem});
const state=await pilotControl({action:'authorize-production',instance,destination,grant,pem,testPem});
const db=new PlatformRegistry(join(destination,'platform.sqlite'));
try{
  assert.equal(db.accept(token,sample(state.planRevision),Date.now(),grant.approval).status,'stored');
}finally{db.close();}
