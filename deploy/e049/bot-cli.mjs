import {readFileSync} from 'node:fs';
import {parseJson} from '../../tools/monitoring-kit/input.mjs';
import {controlBot} from './bot-control.mjs';
process.umask(0o077);
try{
  const [action,instance,destination]=process.argv.slice(2),input=readFileSync(0);
  if(input.length>4096||process.getuid()===0)throw Error();
  const state=await controlBot({action,instance,destination,grant:input.length?parseJson(input):undefined,
    pem:MILY_PRODUCTION_PUBLIC_KEY,testPem:MILY_OPERATOR_PUBLIC_KEY});
  console.log(JSON.stringify(state));
}catch{process.exitCode=1;}
