import assert from 'node:assert/strict';
import {cpSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
const report={stage:'build',passed:false};
try{
 process.umask(0o077);assert.notEqual(process.getuid(),0);
 cpSync('/input/current-source','/lab/source',{recursive:true});
 execFileSync('python3',['/lab/source/deploy/source/sdk.py','prepare','/lab/source/config/platform-build-lock.json','/input/sdk-public.pem','/lab/sdk','--archive','/input/sdk.tar.gz'],{cwd:'/lab',stdio:'inherit',timeout:300000});
 // Release the preparation controller before the measured build, as on the VPS.
 // Keeping a Node process holding copied-source metadata biases the 512 MiB test.
 const finish=`import json,pathlib,sys\ncode=int(sys.argv[1]);r={'stage':'build','passed':False,'exitCode':code}\ntry:\n if code!=0:raise ValueError('Build exited '+str(code))\n root=pathlib.Path('/lab/output/mily-os-platform');kit=json.loads((root/'kit.json').read_text())\n assert kit['trust']=='local-build' and (root/'tools/collector-config.mjs').is_file()\n r.update(passed=True,releaseId=kit['releaseId'])\nexcept Exception as e:r['error']=str(e)\nfinally:pathlib.Path('/lab/memory-build.json').write_text(json.dumps(r,indent=2)+'\\n');print(json.dumps(r))\nsys.exit(0 if r['passed'] else 1)\n`;
 const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
 const command='/lab/source/deploy/source/build.sh /lab/sdk/extracted/mily-platform-sdk /input/sdk-public.pem /lab/output; code=$?; exec python3 -c '+quote(finish)+' "$code"';
 assert.equal(typeof process.execve,'function');process.chdir('/lab');
 process.execve('/bin/sh',['sh','-c',command],process.env);
 throw Error('Process replacement unexpectedly returned');
}catch(e){report.error=String(e.message).slice(-3000);process.exitCode=1}
finally{writeFileSync('/lab/memory-build.json',JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report))}
