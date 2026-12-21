import {readFileSync} from 'node:fs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
import {pilotControl} from './pilot.mjs';

process.umask(0o077);
try{
  const [action,instance,destination]=process.argv.slice(2);
  const input=readFileSync(0);
  if(input.length>4096||process.getuid()===0)throw Error();
  const grant=input.length?parseJson(input):undefined;
  const result=await pilotControl({action,instance,destination,grant,pem:MILY_PRODUCTION_PUBLIC_KEY,testPem:MILY_OPERATOR_PUBLIC_KEY});
  console.log(JSON.stringify(result));
}catch{
  console.error('Production scope, approval, generation or registry rejected.');
  process.exitCode=1;
}
