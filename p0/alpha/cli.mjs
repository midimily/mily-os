import {installCollector,rotateCollector,revokeCollector,configureApplication} from './installation.mjs';
import {resolve} from 'node:path';
import {lstatSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {read,regular} from './release.mjs';
import {initialize as initializeInstance,serve,snapshot,switchRelease,restore} from './lifecycle.mjs';

// The signed CLI also exposes initialization to the E022 manager, which retains
// its installation lock while this call stops the provisioner on every exit.
export async function initialize(release,instance,configuration,enrollment,tlsKey,tlsCert,{timeoutMs=60000}={}){
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>60000)throw Error('Initialization timeout must be between 1 and 60000 ms');
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(new Error('Platform initialization timed out')),timeoutMs);
 const terminate=()=>controller.abort(new Error('Platform initialization interrupted'));
 process.once('SIGTERM',terminate);process.once('SIGINT',terminate);
 try{return await initializeInstance(release,instance,configuration,enrollment,tlsKey,tlsCert,{signal:controller.signal})}
 finally{clearTimeout(timer);process.removeListener('SIGTERM',terminate);process.removeListener('SIGINT',terminate)}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
const [operation,...args]=process.argv.slice(2);
try{
 let result;
 if(operation==='init'&&args.length===6){const [release,instance,c,e,key,cert]=args.map(p=>resolve(p));if((lstatSync(regular(e)).mode&0o077)!==0)throw new Error('Enrollment file permissions too broad');result=await initialize(release,instance,read(regular(c)),read(e),key,cert)}
 else if(operation==='install-collector'&&args.length===3)result=installCollector(resolve(args[0]),read(regular(resolve(args[1]))),resolve(args[2]));
 else if(operation==='configure-application'&&args.length===2)result=configureApplication(resolve(args[0]),read(regular(resolve(args[1]))));
 else if(operation==='rotate-collector'&&args.length===3)result=rotateCollector(resolve(args[0]),args[1],resolve(args[2]));
 else if(operation==='revoke-collector'&&args.length===2)result=revokeCollector(resolve(args[0]),args[1]);
 else if(operation==='serve'&&args.length===1){await serve(resolve(args[0]),info=>console.log(JSON.stringify(info)));if(process.connected)process.disconnect();}
 else if(operation==='snapshot'&&args.length===2)result=snapshot(...args.map(p=>resolve(p)));
 else if(operation==='switch'&&args.length===3)result=switchRelease(...args.map(p=>resolve(p)));
 else if(operation==='restore'&&args.length===3)result=restore(...args.map(p=>resolve(p)));
 else throw new Error('Usage: init release instance config enrollment tls-key tls-cert | serve instance | install-collector instance spec new-token | rotate-collector instance id new-token | revoke-collector instance id | snapshot instance destination | switch instance release backup | restore snapshot destination release');
 if(result)console.log(JSON.stringify(result));
}catch(error){console.error(error.message);process.exitCode=1}
}
