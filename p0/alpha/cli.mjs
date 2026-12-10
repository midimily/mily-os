import {installCollector,revokeCollector,configureApplication} from './installation.mjs';
import {resolve} from 'node:path';
import {lstatSync} from 'node:fs';
import {read,regular} from './release.mjs';
import {initialize,serve,snapshot,switchRelease,restore} from './lifecycle.mjs';
const [operation,...args]=process.argv.slice(2);
try{
 let result;
 if(operation==='init'&&args.length===6){const [release,instance,c,e,key,cert]=args.map(p=>resolve(p));if((lstatSync(regular(e)).mode&0o077)!==0)throw new Error('Enrollment file permissions too broad');result=await initialize(release,instance,read(regular(c)),read(e),key,cert)}
 else if(operation==='install-collector'&&args.length===3)result=installCollector(resolve(args[0]),read(regular(resolve(args[1]))),resolve(args[2]));
 else if(operation==='configure-application'&&args.length===2)result=configureApplication(resolve(args[0]),read(regular(resolve(args[1]))));
 else if(operation==='revoke-collector'&&args.length===2)result=revokeCollector(resolve(args[0]),args[1]);
 else if(operation==='serve'&&args.length===1){await serve(resolve(args[0]),info=>console.log(JSON.stringify(info)));if(process.connected)process.disconnect();}
 else if(operation==='snapshot'&&args.length===2)result=snapshot(...args.map(p=>resolve(p)));
 else if(operation==='switch'&&args.length===3)result=switchRelease(...args.map(p=>resolve(p)));
 else if(operation==='restore'&&args.length===3)result=restore(...args.map(p=>resolve(p)));
 else throw new Error('Usage: init release instance config enrollment tls-key tls-cert | serve instance | snapshot instance destination | switch instance release backup | restore snapshot destination release');
 if(result)console.log(JSON.stringify(result));
}catch(error){console.error(error.message);process.exitCode=1}
