import {coldCosts} from './cold.mjs';
process.umask(0o077);
try{
  const args=process.argv.slice(2);
  if(process.getuid()===0||process.env.USER!=='mily-analysis'||![3,4].includes(args.length))throw Error();
  console.log(JSON.stringify(await coldCosts('/var/lib/mily-analysis',...args)));
}catch{
  console.error('Cold cost check refused. Check the transaction, external pin, private files and latest ledger.');
  process.exitCode=2;
}
