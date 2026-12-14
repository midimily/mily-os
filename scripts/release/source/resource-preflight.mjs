import {readFileSync,statfsSync} from 'node:fs';
import {availableParallelism} from 'node:os';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertPlatformMemory} from '../../../deploy/test-kit/resources.mjs';
import {checkHost,parseOS} from '../../../deploy/test-kit/policy.mjs';
try{
 if(process.platform!=='linux'||process.getuid()===0)throw Error('Use a non-root Linux build user');
 checkHost('platform',parseOS(readFileSync('/etc/os-release','utf8')),process.arch);
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');process.chdir(root);
 const disk=statfsSync(root,{bigint:true}),free=disk.bavail*disk.bsize;
 if(free<3n*1024n**3n)throw Error('Reserve at least 3 GiB free for initial SDK/build work; data/backups need additional space');
 const memory=assertPlatformMemory(undefined,{phase:'build'});
 console.log(JSON.stringify({os:'debian12',arch:'amd64',cpuCount:availableParallelism(),freeDiskMiB:Number(free/1048576n),systemdPID1:readFileSync('/proc/1/comm','utf8').trim()==='systemd',...memory}));
}catch(error){
 if(error.report)console.error(JSON.stringify(error.report));
 console.error(error.message);process.exitCode=2;
}
